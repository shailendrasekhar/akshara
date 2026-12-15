"""
Serve the Akshara web prototype on http://localhost:8000.

Sends the cross-origin isolation headers that let the voice model use several
CPU threads (WebAssembly threads need SharedArrayBuffer). Pass --no-isolation
to see the single-threaded speed a plain static host such as GitHub Pages gives.

    uv run web/serve.py [--port 8000] [--no-isolation]
"""

import argparse
import functools
import http.server
from pathlib import Path


class Handler(http.server.SimpleHTTPRequestHandler):
    isolate = True
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".js": "text/javascript", ".mjs": "text/javascript"}

    def end_headers(self):
        if self.isolate:
            self.send_header("Cross-Origin-Opener-Policy", "same-origin")
            # credentialless: CDN scripts and fonts still load without CORP headers
            self.send_header("Cross-Origin-Embedder-Policy", "credentialless")
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[1])
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--no-isolation", action="store_true")
    args = parser.parse_args()
    Handler.isolate = not args.no_isolation
    handler = functools.partial(Handler, directory=str(Path(__file__).parent))
    with http.server.ThreadingHTTPServer(("127.0.0.1", args.port), handler) as httpd:
        mode = "without" if args.no_isolation else "with"
        print(f"Akshara: http://localhost:{args.port}  ({mode} cross-origin isolation)")
        httpd.serve_forever()


if __name__ == "__main__":
    main()
