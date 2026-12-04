import http.server
import json
import os
import socketserver
import sys
from urllib.parse import unquote, urlparse

PORT = 3000
ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
ENV_LOCAL_PATH = os.path.join(ROOT_DIR, '.env.local')
RUNTIME_CONFIG_PATHS = {'/client/runtime-config.js', '/runtime-config.js'}


def _read_env_local():
    data = {}
    if not os.path.isfile(ENV_LOCAL_PATH):
        return data
    try:
        with open(ENV_LOCAL_PATH, 'r', encoding='utf-8', errors='ignore') as f:
            for raw in f:
                line = raw.strip()
                if not line or line.startswith('#') or '=' not in line:
                    continue
                key, value = line.split('=', 1)
                key = key.strip()
                value = value.strip().strip('"').strip("'")
                if key:
                    data[key] = value
    except Exception:
        return {}
    return data


def _build_runtime_config_js():
    # Browser-safe values only. Never expose Clerk secret keys or backend secrets.
    env = _read_env_local()
    publishable_key = (
        env.get('CLERK_PUBLISHABLE_KEY')
        or env.get('VITE_CLERK_PUBLISHABLE_KEY')
        or env.get('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY')
        or ''
    ).strip()
    api_base_url = (
        env.get('API_BASE_URL')
        or env.get('VITE_API_BASE_URL')
        or env.get('NEXT_PUBLIC_API_BASE_URL')
        or ''
    ).strip()

    # Only include non-secret runtime config keys used by the frontend.
    cfg = {}
    if publishable_key:
        cfg['clerkPublishableKey'] = publishable_key
    if api_base_url:
        cfg['apiBaseUrl'] = api_base_url

    payload = json.dumps(cfg)
    return (
        "window.__WS_RUNTIME_CONFIG__ = Object.assign({}, window.__WS_RUNTIME_CONFIG__ || {}, "
        + payload + ");\n"
    )


class NoCacheHTTPRequestHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache, no-store, must-revalidate')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        super().end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        path = unquote(parsed.path)

        # Convenience: serve the client app from root
        if path in {'/', '/index.html'}:
            target = '/client/' + (f'?{parsed.query}' if parsed.query else '')
            self.send_response(302)
            self.send_header('Location', target)
            self.end_headers()
            return

        if path in RUNTIME_CONFIG_PATHS:
            body = _build_runtime_config_js().encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'application/javascript; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        return super().do_GET()

    def do_HEAD(self):
        parsed = urlparse(self.path)
        path = unquote(parsed.path)

        if path in {'/', '/index.html'}:
            target = '/client/' + (f'?{parsed.query}' if parsed.query else '')
            self.send_response(302)
            self.send_header('Location', target)
            self.end_headers()
            return

        if path in RUNTIME_CONFIG_PATHS:
            body = _build_runtime_config_js().encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'application/javascript; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            return
        return super().do_HEAD()


if __name__ == '__main__':
    # You can change the port if needed by passing it as an argument
    if len(sys.argv) > 1:
        PORT = int(sys.argv[1])

    with socketserver.TCPServer(("", PORT), NoCacheHTTPRequestHandler) as httpd:
        print(f"Serving at port {PORT} with caching disabled  http://localhost:3000/client/ ")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nShutting down server.")
            httpd.server_close()
