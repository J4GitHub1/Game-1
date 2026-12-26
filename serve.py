# Serves the game folder on this computer only.  Start with:  py serve.py
# It tells the browser to check every file for changes, so a normal reload
# always shows the latest version of the game.
import functools
import http.server
import os


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()


folder = os.path.dirname(os.path.abspath(__file__))
handler = functools.partial(NoCacheHandler, directory=folder)
http.server.ThreadingHTTPServer(('127.0.0.1', 8123), handler).serve_forever()
