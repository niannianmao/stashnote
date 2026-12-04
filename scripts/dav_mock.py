import base64
import os
import shutil
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.abspath(sys.argv[2] if len(sys.argv) > 2 else "./dav-root")
os.makedirs(ROOT, exist_ok=True)


def fs_path(url_path: str) -> str:
    rel = url_path.strip("/")
    return os.path.join(ROOT, *[p for p in rel.split("/") if p])


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        sys.stderr.write("[dav] " + (fmt % args) + "\n")

    def _auth_ok(self) -> bool:
        header = self.headers.get("Authorization", "")
        if not header.startswith("Basic "):
            return False
        try:
            raw = base64.b64decode(header[6:]).decode()
        except Exception:
            return False
        return raw == "tester:secret-pass"

    def _deny(self):
        self.send_response(401)
        self.send_header("WWW-Authenticate", 'Basic realm="dav"')
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _body(self) -> bytes:
        length = int(self.headers.get("Content-Length", "0"))
        return self.rfile.read(length) if length else b""

    def do_PROPFIND(self):
        self._body()
        if not self._auth_ok():
            return self._deny()
        path = fs_path(self.path)
        if not os.path.isdir(path):
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        body = (
            '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response>'
            f"<d:href>{self.path}</d:href><d:propstat><d:prop>"
            "<d:resourcetype><d:collection/></d:resourcetype>"
            "</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>"
            "</d:response></d:multistatus>"
        ).encode()
        self.send_response(207)
        self.send_header("Content-Type", "application/xml; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_MKCOL(self):
        self._body()
        if not self._auth_ok():
            return self._deny()
        path = fs_path(self.path)
        if os.path.isdir(path):
            self.send_response(405)
        else:
            os.makedirs(path, exist_ok=True)
            self.send_response(201)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        if not self._auth_ok():
            return self._deny()
        path = fs_path(self.path)
        if not os.path.isfile(path):
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        data = open(path, "rb").read()
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("ETag", '"%d"' % len(data))
        self.end_headers()
        self.wfile.write(data)

    def do_PUT(self):
        if not self._auth_ok():
            return self._deny()
        data = self._body()
        path = fs_path(self.path)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        existed = os.path.isfile(path)
        with open(path, "wb") as fh:
            fh.write(data)
        self.send_response(204 if existed else 201)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_MOVE(self):
        self._body()
        if not self._auth_ok():
            return self._deny()
        src = fs_path(self.path)
        dest_url = self.headers.get("Destination", "")
        if dest_url.startswith("http"):
            dest_url = "/" + dest_url.split("/", 3)[-1]
        dest = fs_path(dest_url)
        if not os.path.isfile(src):
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        if os.path.isfile(dest):
            os.remove(dest)
        shutil.move(src, dest)
        self.send_response(201)
        self.send_header("Content-Length", "0")
        self.end_headers()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8899
    print(f"serving {ROOT} on {port}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
