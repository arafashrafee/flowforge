#!/Library/Frameworks/Python.framework/Versions/3.12/bin/python3
"""Operator-run, offline macOS TLS fixture. Do not run inside Codex.

Run with the pinned Python and -I -B under /usr/bin/env -i (see delivery command).
Only newly owned /private/tmp evidence is written. No imports of signing keys,
trust-store changes, downloads, Git operations or acquisition retries occur.
PASS covers these functional fixtures; native-trust fallback exclusion is NOT PROVEN.
Private TLS keys are retained in the owner-only evidence directory: never commit it.
"""
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import secrets
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parent.parent
CURL = "/usr/bin/curl"
OPENSSL = "/usr/bin/openssl"
PYTHON = "/Library/Frameworks/Python.framework/Versions/3.12/bin/python3"
CLIENT_ENV = {"CURL_SSL_BACKEND": "openssl"}
PINS = {
    CURL: "625cd93eb0043214d5f74974d34f0b4d748977473e236a2e7f4704ecc2b95950",
    OPENSSL: "49db04c17e3a8c169ebc48a1149d78c165a86c04913203f46b2a14ce7f4a14fc",
    PYTHON: "f4cd716d4b54f205398bec6932cc59361b087494ca2ddb157a5e8631d4d6f863",
    "/Library/Frameworks/Python.framework/Versions/3.12/lib/python3.12/ssl.py":
        "b9addb96665151a7c07292ac83d4ab53c226d5d3e08adffd230a7bfcce069f77",
}
MANIFEST = ROOT / "docs/evidence/phase-3b3e-b2/a01-acquisition-manifest.json"
MANIFEST_SHA = "e44f00fe29e0b331b05e4572fd8f4d178b178eae2d4116f59e6027be2351983f"
BODY = b"FlowForge offline loopback TLS fixture\n"
CASES = (
    ("valid_before", "good", "good", 0),
    ("wrong_ca", "good", "wrong", 60),
    ("wrong_hostname", "wrong_name", "good", 60),
    ("empty_ca", "good", "empty", 77),
    ("missing_ca", "good", "missing", 77),
    ("malformed_ca", "good", "malformed", 77),
    ("valid_after", "good", "good", 0),
)


class Blocked(RuntimeError):
    pass


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write_text(path, text):
    with path.open("x", encoding="utf-8") as output:
        output.write(text)


def write_json(path, data):
    write_text(path, json.dumps(data, indent=2, sort_keys=True) + "\n")


def command(out, name, argv, env, timeout):
    write_json(out / (name + ".command.json"), {"argv": argv, "environment": env})
    started = time.monotonic()
    code, failure = None, None
    with (out / (name + ".stdout")).open("xb") as stdout, \
            (out / (name + ".stderr")).open("xb") as stderr:
        try:
            result = subprocess.run(argv, env=env, stdin=subprocess.DEVNULL,
                                    stdout=stdout, stderr=stderr, timeout=timeout)
            code = result.returncode
        except subprocess.TimeoutExpired:
            failure = "PROCESS_DEADLINE_EXCEEDED"
    write_json(out / (name + ".exit.json"), {
        "exit_code": code, "failure": failure,
        "elapsed_monotonic_seconds": time.monotonic() - started,
    })
    require(failure is None, name + ": deadline exceeded")
    return code


def active_backend(text):
    first = text.splitlines()[0] if text else ""
    # MultiSSL prints inactive libraries in parentheses (also remove machine tuple).
    return re.sub(r"\([^)]*\)", "", first)


def preflight(out, summary):
    if os.geteuid() == 0:
        raise Blocked("Root execution is forbidden")
    if (platform.system() != "Darwin" or not sys.flags.isolated
            or not sys.dont_write_bytecode):
        raise Blocked("Requires macOS and pinned Python isolated/no-bytecode mode (-I -B)")
    if len(sys.argv) != 1 or Path(sys.executable).resolve() != Path(PYTHON).resolve():
        raise Blocked("Unexpected interpreter or arguments; no target overrides allowed")
    identities = {}
    for name, expected in PINS.items():
        identities[name] = sha(Path(name))
        if identities[name] != expected:
            raise Blocked("Installed tool identity changed: " + name)
    if sha(MANIFEST) != MANIFEST_SHA:
        raise Blocked("Acquisition manifest changed")
    summary["tool_sha256"] = identities
    summary["manifest_sha256"] = MANIFEST_SHA
    for name, env in (("selected", CLIENT_ENV),
                      ("fallback", {"CURL_SSL_BACKEND": "not-a-real-backend"})):
        code = command(out, "backend-" + name,
                       [CURL, "--disable", "--version"], env, 5)
        text = (out / ("backend-" + name + ".stdout")).read_text()
        require(code == 0, "Version query failed")
        visible = active_backend(text)
        if name == "selected":
            require("curl 8.7.1 " in visible and "LibreSSL/3.3.6" in visible
                    and "SecureTransport" not in visible, "Active LibreSSL not established")
        else:
            require("SecureTransport" in visible and "LibreSSL/3.3.6" not in visible,
                    "Unexpected fallback behavior; do not send any fallback request")
    summary["backend_selection"] = "PASS_VERSION_QUERY_ONLY"
    summary["fallback_guard"] = "PASS_REJECTED_BEFORE_REQUEST"
    code = command(out, "curl-help", [CURL, "--disable", "--help", "all"], CLIENT_ENV, 5)
    text = (out / "curl-help.stdout").read_text()
    require(code == 0, "Cannot inspect client capabilities")
    for option in ("--cacert", "--capath", "--ca-native", "--resolve", "--max-filesize"):
        require(option in text, "Missing advertised option " + option)


def listener():
    owned = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        owned.bind(("127.0.0.1", 0))
        address, port = owned.getsockname()
        require(address == "127.0.0.1" and port >= 1024, "Unexpected bind scope")
        owned.listen(2)
        owned.settimeout(0.2)
        return owned
    except BaseException:
        owned.close()
        raise


def certificates(out):
    for name in ("good", "wrong"):
        config = out / (name + "-ca.cnf")
        write_text(config, "[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ca\n"
                   "[dn]\nCN=FlowForge Offline " + name + " " + secrets.token_hex(12) + "\n"
                   "[ca]\nbasicConstraints=critical,CA:true,pathlen:0\n"
                   "keyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n")
        env = {"OPENSSL_CONF": str(config), "RANDFILE": str(out / "random-seed")}
        code = command(out, name + "-ca-generation", [OPENSSL, "req", "-x509", "-newkey",
                       "rsa:2048", "-nodes", "-sha256", "-days", "1", "-config", str(config),
                       "-keyout", str(out / (name + "-ca.key")),
                       "-out", str(out / (name + "-ca.pem"))], env, 20)
        require(code == 0, "CA generation failed")
    for name, hostname in (("good", "localhost"), ("wrong_name", "wrong-host.invalid")):
        config = out / (name + "-leaf.cnf")
        write_text(config, "[req]\nprompt=no\ndistinguished_name=dn\n[dn]\nCN=" + hostname +
                   "\n[server]\nbasicConstraints=critical,CA:false\n"
                   "keyUsage=critical,digitalSignature,keyEncipherment\n"
                   "extendedKeyUsage=serverAuth\nsubjectAltName=DNS:" + hostname + "\n")
        env = {"OPENSSL_CONF": str(config), "RANDFILE": str(out / "random-seed")}
        code = command(out, name + "-csr-generation", [OPENSSL, "req", "-new", "-newkey",
                       "rsa:2048", "-nodes", "-config", str(config),
                       "-keyout", str(out / (name + "-leaf.key")),
                       "-out", str(out / (name + "-leaf.csr"))], env, 20)
        require(code == 0, "CSR generation failed")
        code = command(out, name + "-certificate-signing", [OPENSSL, "x509", "-req",
                       "-in", str(out / (name + "-leaf.csr")), "-CA", str(out / "good-ca.pem"),
                       "-CAkey", str(out / "good-ca.key"), "-set_serial", "0x" + secrets.token_hex(16),
                       "-days", "1", "-sha256", "-extfile", str(config), "-extensions", "server",
                       "-out", str(out / (name + "-leaf.pem"))], env, 20)
        require(code == 0, "Leaf signing failed")
        code = command(out, name + "-certificate-inspection", [OPENSSL, "x509", "-noout",
                       "-text", "-in", str(out / (name + "-leaf.pem"))], env, 5)
        text = (out / (name + "-certificate-inspection.stdout")).read_text()
        require(code == 0 and "DNS:" + hostname in text, "SAN inspection failed")
        require("Authority Information Access" not in text and "CRL Distribution Points" not in text,
                "Unexpected certificate network pointers")
    write_text(out / "empty-ca.pem", "")
    write_text(out / "malformed-ca.pem", "This is deliberately not a certificate.\n")
    require(not (out / "missing-ca.pem").exists(), "Missing CA path unexpectedly exists")
    empty = out / "empty-ca-directory"
    empty.mkdir(mode=0o700)
    for path in out.glob("*.key"):
        require(stat.S_IMODE(path.stat().st_mode) == 0o600, "Private key permissions")


class Fixture:
    def __init__(self, owned, context, path):
        self.socket, self.context, self.path = owned, context, path
        self.port = owned.getsockname()[1]
        self.stop = threading.Event()
        self.requests, self.connections, self.events = 0, 0, []
        self.error = None
        self.active = None
        self.active_lock = threading.Lock()
        self.thread = threading.Thread(target=self.serve, daemon=True)

    def serve(self):
        while not self.stop.is_set():
            try:
                peer, address = self.socket.accept()
            except socket.timeout:
                continue
            except OSError:
                if not self.stop.is_set():
                    self.error = "Unexpected accept failure"
                break
            self.connections += 1
            tls = None
            deadline = time.monotonic() + 3
            try:
                with self.active_lock:
                    self.active = peer
                require(address[0] == "127.0.0.1", "Non-loopback peer")
                require(self.connections <= 1, "Unexpected additional fixture connection")
                peer.settimeout(max(0.001, deadline - time.monotonic()))
                tls = self.context.wrap_socket(peer, server_side=True,
                                              do_handshake_on_connect=False)
                with self.active_lock:
                    self.active = tls
                    require(not self.stop.is_set(), "Fixture stopping")
                with tls:
                    remaining = deadline - time.monotonic()
                    require(remaining > 0, "Connection deadline exceeded before handshake")
                    tls.settimeout(remaining)
                    tls.do_handshake()
                    data = b""
                    while b"\r\n\r\n" not in data and len(data) < 8192:
                        remaining = deadline - time.monotonic()
                        require(remaining > 0, "Connection deadline exceeded during headers")
                        tls.settimeout(remaining)
                        chunk = tls.recv(min(1024, 8192 - len(data)))
                        if not chunk:
                            break
                        data += chunk
                    if not data:
                        self.events.append({"event": "TLS_PEER_CLOSED_WITHOUT_HTTP"})
                        continue
                    require(b"\r\n\r\n" in data, "Incomplete or oversized HTTP headers")
                    require(data.startswith(("GET " + self.path + " HTTP/1.1\r\n").encode()),
                            "Unexpected fixture request")
                    require(("\r\nHost: localhost:" + str(self.port) + "\r\n").encode() in data,
                            "Unexpected Host header")
                    self.requests += 1
                    remaining = deadline - time.monotonic()
                    require(remaining > 0, "Connection deadline exceeded before response")
                    tls.settimeout(remaining)
                    tls.sendall(b"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: " +
                                str(len(BODY)).encode() + b"\r\n\r\n" + BODY)
                    self.events.append({"event": "HTTP_RESPONSE", "bytes": len(BODY)})
            except (TimeoutError, OSError) as error:
                self.events.append({"event": "TLS_OR_SOCKET_ERROR", "type": type(error).__name__,
                                    "message": str(error)})
            except Exception as error:
                self.error = str(error)
            finally:
                if tls is not None:
                    tls.close()
                peer.close()
                with self.active_lock:
                    self.active = None

    def close(self):
        self.stop.set()
        with self.active_lock:
            if self.active is not None:
                try:
                    self.active.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
                self.active.close()
        self.socket.close()
        if self.thread.ident is not None:
            self.thread.join(timeout=6)
            require(not self.thread.is_alive(), "Fixture thread did not terminate")


def run_case(out, name, cert_name, ca_name, expected_exit, context, owned):
    fixture = None
    ca = None
    cleanup_error = None
    try:
        path = "/" + secrets.token_hex(16) + "/" + name
        fixture = Fixture(owned, context, path)
        url = "https://localhost:" + str(fixture.port) + path
        ca = out / {"good": "good-ca.pem", "wrong": "wrong-ca.pem", "empty": "empty-ca.pem",
                    "missing": "missing-ca.pem", "malformed": "malformed-ca.pem"}[ca_name]
        require(not any((out / "empty-ca-directory").iterdir()), "CA directory not empty")
        argv = [CURL, "--disable", "--globoff", "--proxy", "", "--noproxy", "*",
                "--proto", "=https", "--tlsv1.2", "--no-ca-native", "--cacert", str(ca),
                "--capath", str(out / "empty-ca-directory"), "--ipv4", "--http1.1",
                "--resolve", "localhost:" + str(fixture.port) + ":127.0.0.1",
                "--max-redirs", "0", "--retry", "0", "--connect-timeout", "3",
                "--max-time", "8", "--max-filesize", "1048576", "--fail", "--silent",
                "--show-error", "--output", str(out / (name + ".body")),
                "--write-out", "%{json}", "--url", url]
        fixture.thread.start()
        code = command(out, name, argv, CLIENT_ENV, 10)
    finally:
        try:
            if fixture is None:
                owned.close()
            else:
                fixture.close()
        except Exception as error:
            cleanup_error = type(error).__name__ + ": " + str(error)
            owned.close()
        finally:
            write_json(out / (name + ".server.json"), {
                "bind": "127.0.0.1", "port": fixture.port if fixture else None,
                "http_requests": fixture.requests if fixture else 0,
                "connections": fixture.connections if fixture else 0,
                "events": fixture.events if fixture else [],
                "error": fixture.error if fixture else "Fixture setup did not complete",
                "certificate_file": cert_name + "-leaf.pem",
                "ca_bundle_file": str(ca) if ca is not None else None,
                "cleanup_error": cleanup_error,
                "thread_stopped": not fixture.thread.is_alive() if fixture else True,
            })
    require(cleanup_error is None, "Fixture cleanup failed: " + str(cleanup_error))
    require(fixture.error is None, "Fixture error: " + str(fixture.error))
    meta = json.loads((out / (name + ".stdout")).read_text())
    require(code == expected_exit, name + ": unexpected exit " + str(code))
    require(meta["num_redirects"] == 0 and meta["url_effective"] == url, "URL/redirect mismatch")
    require(meta.get("remote_ip", "") in ("", "127.0.0.1"), "Unexpected remote address")
    require(fixture.connections <= 1, "Unexpected connection retry")
    if expected_exit == 0:
        require(meta["http_code"] == 200 and meta["ssl_verify_result"] == 0,
                "Successful TLS/HTTP verification missing")
        require(meta["remote_ip"] == "127.0.0.1" and fixture.requests == 1, "Loopback control failed")
        require((out / (name + ".body")).read_bytes() == BODY, "Unexpected control payload")
    else:
        require(fixture.requests == 0, "Negative test released HTTP request")
        require(not (out / (name + ".body")).exists()
                or (out / (name + ".body")).stat().st_size == 0, "Negative response payload")
        if name == "wrong_hostname":
            require(re.search(r"hostname|subject.*name|alternative.*name",
                              (out / (name + ".stderr")).read_text(), re.I),
                    "Expected hostname-verification diagnostic missing")
    return {"case": name, "status": "PASS", "exit_code": code, "http_requests": fixture.requests,
            "classification": "CA_LOAD_REJECTION" if code == 77 else
                              ("TLS_CERTIFICATE_REJECTION" if code == 60 else "TLS_HTTP_SUCCESS")}


def main():
    os.umask(0o077)
    out = Path(tempfile.mkdtemp(prefix="flowforge-b2-a02-host-tls-", dir="/private/tmp"))
    require(stat.S_IMODE(out.stat().st_mode) == 0o700 and out.stat().st_uid == os.getuid(),
            "Unexpected evidence directory ownership/mode")
    print("Private evidence directory:", out, flush=True)
    summary = {"status": "IN_PROGRESS", "cases": [], "functional_tests_passed": False,
               "native_trust_fallback_exclusion": "NOT_PROVEN",
               "native_trust_limit": "Neither generated CA is native-trusted; no native-only trust control.",
               "network_scope": "Fixed localhost URLs, AF_INET127.0.0.1 listeners, static curl --resolve; no packet-capture claim.",
               "external_acquisition": "NOT_ATTEMPTED", "d1_d4_approved": False,
               "production_http": "UNCHANGED_DISABLED", "private_keys": "RETAINED_HERE_NEVER_COMMIT"}
    owned = None
    try:
        preflight(out, summary)
        try:
            owned = listener()
        except OSError as error:
            raise Blocked("Loopback bind denied; no escalation or fallback: " + str(error)) from error
        certificates(out)
        import ssl  # Existing, identity-checked standard library; no network APIs invoked.
        summary["server_ssl_version"] = ssl.OPENSSL_VERSION
        contexts = {}
        for name in ("good", "wrong_name"):
            ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            ctx.minimum_version = ssl.TLSVersion.TLSv1_2
            ctx.load_cert_chain(out / (name + "-leaf.pem"), out / (name + "-leaf.key"))
            contexts[name] = ctx
        for index, (name, cert_name, ca_name, expected_exit) in enumerate(CASES):
            if index:
                owned = listener()
            # Keep a defensive reference until run_case's owned-socket cleanup completes.
            summary["cases"].append(run_case(out, name, cert_name, ca_name,
                                             expected_exit, contexts[cert_name], owned))
            owned = None
        summary["functional_tests_passed"] = True
        summary["status"] = "PASS_FUNCTIONAL_ONLY"
    except Blocked as error:
        summary["status"], summary["failure"] = "BLOCKED", str(error)
    except KeyboardInterrupt:
        summary["status"], summary["failure"] = "INTERRUPTED", "Operator interrupted"
    except Exception as error:
        summary["status"], summary["failure"] = "FAIL", type(error).__name__ + ": " + str(error)
    finally:
        if owned is not None:
            owned.close()
        completed = {case["case"] for case in summary["cases"]}
        summary["not_completed"] = [name for name, *_ in CASES if name not in completed]
        summary["script_sha256"] = sha(Path(__file__))
        write_json(out / "results.json", summary)
        files = sorted(p for p in out.iterdir() if p.is_file())
        for path in files:
            require(not path.is_symlink() and stat.S_IMODE(path.stat().st_mode) == 0o600
                    and path.stat().st_uid == os.getuid(),
                    "Unexpected evidence file ownership/mode")
        write_json(out / "SHA256SUMS.json", [
            {"file": p.name, "bytes": p.stat().st_size, "sha256": sha(p)} for p in files
        ])
        for row in json.loads((out / "SHA256SUMS.json").read_text()):
            require(sha(out / row["file"]) == row["sha256"], "Retained-byte integrity failure")
        print(summary["status"], "- native trust fallback exclusion: NOT PROVEN", flush=True)
        print("Evidence retained; contains private test keys. Do not commit:", out, flush=True)
    return 0 if summary["status"] == "PASS_FUNCTIONAL_ONLY" else 1


if __name__ == "__main__":
    raise SystemExit(main())
