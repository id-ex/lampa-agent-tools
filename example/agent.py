#!/usr/bin/env python3
"""Простейший «агент» для Lampa Agent Tools: принимает команды в /do и передаёт их в Lampa.

    python3 agent.py                      # Lampa на этом же устройстве
    python3 agent.py --host 0.0.0.0       # Lampa на другом устройстве домашней сети
    curl -d '{"do": "library"}' http://127.0.0.1:9127/do

    python3 agent.py --mcp                # инструмент lampa для Claude Code и любых агентов с MCP (stdio)

Команды принимаются только с этого компьютера и не со страниц браузера. Зависимостей нет.
"""
import argparse, http.server, itertools, json, queue, select, socket, sys, threading, time, urllib.error, urllib.request

orders, answers, number = queue.Queue(), {}, itertools.count(1)
HOLD = 20    # сколько секунд плагин ждёт поручения в одном запросе
LIMIT = 170  # сколько ждать ответа: запуск видео перебирает источники


class Agent(http.server.BaseHTTPRequestHandler):
    def send(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "content-type")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send({})

    def do_POST(self):
        try:
            data = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or "{}")
        except ValueError:
            return self.send({"error": "нужен JSON"}, 400)
        if self.path == "/do":
            return self.ask(data)
        if self.path == "/lampa":
            return self.plugin(data)
        self.send({"error": "есть /do и /lampa"}, 404)

    def ask(self, order):
        """Команда от человека, скрипта или модели: ждём, пока её выполнит Lampa."""
        if self.headers.get("Origin") or self.client_address[0] != "127.0.0.1":
            return self.send({"error": "команды — только с этого компьютера"}, 403)
        n, answer = next(number), queue.Queue()
        answers[n] = answer
        orders.put((n, order))
        try:
            got = answer.get(timeout=LIMIT)
            self.send(got["data"] if "data" in got else {"error": got.get("error")})
        except queue.Empty:
            self.send({"error": "Lampa не ответила: она открыта, расширение добавлено?"}, 504)
        finally:
            answers.pop(n, None)

    def plugin(self, data):
        """Плагин принёс ответ на прошлое поручение и ждёт следующего."""
        if data.get("id") in answers:
            answers[data["id"]].put(data)
        end = time.time() + HOLD
        while time.time() < end:
            if self.gone():
                return
            try:
                n, order = orders.get(timeout=0.2)
            except queue.Empty:
                continue
            if n in answers:  # иначе тот, кто просил, уже ушёл
                return self.send({"id": n, "order": order})
        self.send({})

    def gone(self):
        """Lampa закрыли: поручение в такое соединение пропало бы."""
        ready, _, _ = select.select([self.connection], [], [], 0)
        return bool(ready) and not self.connection.recv(1, socket.MSG_PEEK)

    def log_message(self, *args):
        pass


TOOL = {
    "name": "lampa",
    "description": "Фильмы и сериалы в Lampa: включить, продолжить, узнать, что смотрят, и управлять приложением текстом, без снимков экрана. "
                   "Команда — в do, её параметры — в params. Включить или продолжить: play {title, season, episode, voice — озвучка, source, start — с начала}; "
                   "без season и episode — с места остановки. Что на экране: screen — where говорит, где ты, view — что внутри; "
                   "press {n: 12} или {text} — нажать или войти в папку (сезон, озвучку), back — выйти. Источники устроены по-разному, "
                   "иди по ним, как по папкам. player — что играет, пауза, перемотка. open {title} — карточка фильма. Остальное: help.",
    "inputSchema": {"type": "object", "required": ["do"], "properties": {
        "do": {"type": "string", "description": "команда: help, play, player, library, show, search, open, screen, press, type, key, back"},
        "params": {"type": "object", "description": "параметры команды"}}},
}


def mcp(port):
    """MCP поверх stdio. Команды идут в /do, поэтому сервер может быть и чужим: порт один на всех."""
    def call(args):
        body = json.dumps({**(args.get("params") or {}), "do": args.get("do")}).encode()
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/do", body, timeout=LIMIT + 10) as r:
                data = json.load(r)
        except urllib.error.HTTPError as e:
            data = json.load(e)
        bad = set(data) == {"error"} if isinstance(data, dict) else False
        return {"content": [{"type": "text", "text": data["error"] if bad else json.dumps(data, ensure_ascii=False)}], "isError": bad}

    for line in sys.stdin:
        if not line.strip():
            continue
        q = json.loads(line)
        if "id" not in q:
            continue  # уведомление, ответа не ждут
        out, params = {"jsonrpc": "2.0", "id": q["id"]}, q.get("params") or {}
        if q["method"] == "initialize":
            out["result"] = {"protocolVersion": params.get("protocolVersion", "2025-06-18"), "capabilities": {"tools": {}}, "serverInfo": {"name": "lampa", "version": "2"}}
        elif q["method"] == "tools/list":
            out["result"] = {"tools": [TOOL]}
        elif q["method"] == "tools/call":
            out["result"] = call(params.get("arguments") or {})
        elif q["method"] == "ping":
            out["result"] = {}
        else:
            out["error"] = {"code": -32601, "message": "нет такого метода"}
        print(json.dumps(out, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=9127)
    p.add_argument("--mcp", action="store_true", help="говорить по MCP через stdin и stdout")
    a = p.parse_args()
    try:
        server = http.server.ThreadingHTTPServer((a.host, a.port), Agent)
    except OSError:
        if not a.mcp:
            raise
        server = None  # agent.py уже запущен: пользуемся им
    if a.mcp:
        if server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
        mcp(a.port)
    else:
        print(f"Жду Lampa на http://{a.host}:{a.port}/lampa, команды — на http://127.0.0.1:{a.port}/do")
        server.serve_forever()
