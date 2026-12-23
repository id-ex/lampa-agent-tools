#!/usr/bin/env python3
"""Простейший «агент» для Lampa Agent Tools: принимает команды в /do и передаёт их в Lampa.

    python3 agent.py                      # Lampa на этом же устройстве
    python3 agent.py --host 0.0.0.0       # Lampa на другом устройстве домашней сети
    curl -d '{"do": "library"}' http://127.0.0.1:9127/do

Команды принимаются только с этого компьютера и не со страниц браузера. Зависимостей нет.
"""
import argparse, http.server, itertools, json, queue, select, socket, threading, time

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


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=9127)
    a = p.parse_args()
    print(f"Жду Lampa на http://{a.host}:{a.port}/lampa, команды — на http://127.0.0.1:{a.port}/do")
    http.server.ThreadingHTTPServer((a.host, a.port), Agent).serve_forever()
