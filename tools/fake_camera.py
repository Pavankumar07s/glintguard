"""Simulated IP camera for testing GlintGuard's Wi-Fi check on your own network.

Answers what a cheap IP camera answers:
  * ONVIF WS-Discovery probes (UDP multicast 239.255.255.250:3702) as a NetworkVideoTransmitter
  * RTSP OPTIONS on TCP 8554
  * an "IPCAM" web page on TCP 8080

  python3 -I tools/fake_camera.py            # Ctrl-C to stop
If the laptop firewall drops inbound traffic, allow the ports while testing:
  sudo ufw allow 8554/tcp && sudo ufw allow 8080/tcp && sudo ufw allow 3702/udp
"""
import socket
import struct
import threading
import uuid
from http.server import BaseHTTPRequestHandler, HTTPServer


def ws_discovery():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(("", 3702))
    mreq = struct.pack("4sl", socket.inet_aton("239.255.255.250"), socket.INADDR_ANY)
    s.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, mreq)
    while True:
        data, addr = s.recvfrom(65535)
        if b"Probe" not in data:
            continue
        reply = (
            '<?xml version="1.0" encoding="UTF-8"?><e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" '
            'xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" '
            'xmlns:dn="http://www.onvif.org/ver10/network/wsdl"><e:Header><w:MessageID>uuid:%s</w:MessageID>'
            '<w:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/ProbeMatches</w:Action></e:Header><e:Body>'
            '<d:ProbeMatches><d:ProbeMatch><d:Types>dn:NetworkVideoTransmitter</d:Types>'
            '<d:Scopes>onvif://www.onvif.org/name/IPCAM-3F2A onvif://www.onvif.org/hardware/TEST-CAM</d:Scopes>'
            '</d:ProbeMatch></d:ProbeMatches></e:Body></e:Envelope>' % uuid.uuid4()
        )
        s.sendto(reply.encode(), addr)
        print("ONVIF probe answered for", addr[0])


def rtsp():
    srv = socket.socket()
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("", 8554))
    srv.listen(8)
    while True:
        c, addr = srv.accept()
        try:
            c.settimeout(2)
            req = c.recv(2048)
            if req.startswith(b"OPTIONS"):
                c.sendall(b"RTSP/1.0 200 OK\r\nCSeq: 1\r\nServer: TestCam RTSP\r\nPublic: OPTIONS, DESCRIBE, SETUP, PLAY\r\n\r\n")
                print("RTSP OPTIONS answered for", addr[0])
        except Exception:
            pass
        finally:
            c.close()


class Web(BaseHTTPRequestHandler):
    def do_GET(self):
        body = b"<html><head><title>IPCAM Web Viewer</title></head><body>Live stream</body></html>"
        self.send_response(200)
        self.send_header("Server", "IPCAM-httpd")
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        print("HTTP", self.client_address[0], self.path)


if __name__ == "__main__":
    threading.Thread(target=ws_discovery, daemon=True).start()
    threading.Thread(target=rtsp, daemon=True).start()
    print("fake camera: ONVIF 3702/udp, RTSP 8554/tcp, HTTP 8080/tcp")
    HTTPServer(("", 8080), Web).serve_forever()
