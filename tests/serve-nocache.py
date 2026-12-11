# Test web server: like "python3 -m http.server", but tells the browser never to keep
# old copies of files (so switching app versions in tests is clean).
import http.server, sys, functools
class H(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()
    def log_message(self, *a): pass
    # Never answer "not modified": the old and new app folders have different file dates.
    def send_head(self):
        for h in ('If-Modified-Since', 'If-None-Match'):
            if h in self.headers: del self.headers[h]
        return super().send_head()
port, directory = int(sys.argv[1]), sys.argv[2]
http.server.ThreadingHTTPServer(('', port), functools.partial(H, directory=directory)).serve_forever()
