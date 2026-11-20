#!/Library/Frameworks/Python.framework/Versions/3.12/bin/python3
"""Operator-run OFFLINE fixture; preparation does not authorize execution.

Run with env -i and the pinned Python -I -S -B. Writes only a newly owned
/private/tmp directory. Retains ALL evidence, including private keys (0600).
No downloads, trust-store changes, external DNS, proxies or external requests.
PASS_FUNCTIONAL_ONLY never means native-root or auxiliary-fetch exclusion proved.
The default-root positive control is OpenSSL FILE/ENV trust, NOT macOS Keychain.

Current refactored revision: runtime tests NOT_RUN; static checks only.
Historical 25-case evidence applies ONLY to the previously tested SHA256
f31230189e191ff290b0790e126590c8f7af698f76ca570c58310fd59151ad9b.
Import defines the guarded entry point without initializing the runtime.
"""


def _run():
    import os
    import sys

    # Configure OpenSSL BEFORE importing ssl, hashlib, or any fixture/client modules.
    # -I does not isolate OpenSSL variables. Children start in a fresh process too.
    os.umask(0o077)
    WORKER = len(sys.argv) == 3 and sys.argv[1] == "--worker"
    if os.geteuid() == 0 or not (sys.flags.isolated and sys.flags.no_site
                                and sys.dont_write_bytecode):
        print("BLOCKED: requires non-root pinned Python -I -S -B", file=sys.stderr)
        sys.exit(2)
    if WORKER:
        BASE = os.path.dirname(os.path.abspath(sys.argv[2]))
    else:
        BASE = "/private/tmp/flowforge-b2-a02-python-tls-" + os.urandom(12).hex()
        os.mkdir(BASE, 0o700)
        for name in ("empty-modules", "empty-engines", "empty-ca-dir"):
            os.mkdir(BASE + "/" + name, 0o700)
        fd = os.open(BASE + "/openssl.cnf", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        os.close(fd)
    try:
        prefix = "/private/tmp/flowforge-b2-a02-python-tls-"
        suffix = BASE[len(prefix):] if BASE.startswith(prefix) else ""
        if len(suffix) != 24 or any(c not in "0123456789abcdef" for c in suffix):
            raise RuntimeError("Unexpected evidence directory")
        for name in ("", "/empty-modules", "/empty-engines", "/empty-ca-dir"):
            entry = os.lstat(BASE + name)
            if (entry.st_uid != os.getuid() or entry.st_mode & 0o170000 != 0o040000
                    or entry.st_mode & 0o777 != 0o700):
                raise RuntimeError("Unsafe evidence directory")
            if name and os.listdir(BASE + name):
                raise RuntimeError("Configuration directory not empty")
        entry = os.lstat(BASE + "/openssl.cnf")
        if (entry.st_uid != os.getuid() or entry.st_mode & 0o170000 != 0o100000
                or entry.st_mode & 0o777 != 0o600):
            raise RuntimeError("Unsafe OpenSSL configuration")
        fd = os.open(BASE + "/openssl.cnf", os.O_RDONLY | os.O_NOFOLLOW)
        try:
            if os.read(fd, 1):
                raise RuntimeError("OpenSSL configuration not empty")
        finally:
            os.close(fd)
    except Exception as error:
        print("BLOCKED:", str(error), "Evidence retained:", BASE, file=sys.stderr)
        sys.exit(2)
    os.environ.clear()
    ENV = {"OPENSSL_CONF": BASE + "/openssl.cnf",
           "OPENSSL_MODULES": BASE + "/empty-modules",
           "OPENSSL_ENGINES": BASE + "/empty-engines"}
    os.environ.update(ENV)

    import hashlib
    import json
    from pathlib import Path
    import platform
    import re
    import socket
    import ssl
    import _ssl
    import stat
    import subprocess
    import threading
    import time

    PYROOT = "/Library/Frameworks/Python.framework/Versions/3.12"
    PYTHON = PYROOT + "/bin/python3"
    OPENSSL = "/usr/bin/openssl"
    PINS = {
        PYTHON: "f4cd716d4b54f205398bec6932cc59361b087494ca2ddb157a5e8631d4d6f863",
        PYROOT + "/lib/python3.12/ssl.py": "b9addb96665151a7c07292ac83d4ab53c226d5d3e08adffd230a7bfcce069f77",
        PYROOT + "/lib/python3.12/lib-dynload/_ssl.cpython-312-darwin.so": "9e2a8366c125b4289921858000789efa1be708cd4ea0c60f6fec99201e1680aa",
        PYROOT + "/lib/libssl.3.dylib": "e3f0c4f6187fa2f56172d94adee8f72fe6391db3c8ee0f03fadac48d13c6e985",
        PYROOT + "/lib/libcrypto.3.dylib": "88e77b77c7070e3d0435054bc61a320841b8d445ed8ec02ecb41b1ec42af09d7",
        OPENSSL: "49db04c17e3a8c169ebc48a1149d78c165a86c04913203f46b2a14ce7f4a14fc",
    }
    BODY_LIMIT = 2 * 1024 * 1024
    HEADER_LIMIT = 32768
    BODY = b"FlowForge offline Python TLS fixture\n"
    ROOT = Path(BASE)
    SCRIPT = Path(__file__).resolve()


    class Blocked(RuntimeError):
        pass


    class Rejected(RuntimeError):
        pass


    def demand(value, message):
        if not value:
            raise Blocked(message)


    def verify(value, message):
        if not value:
            raise AssertionError(message)


    def digest(path):
        return hashlib.sha256(Path(path).read_bytes()).hexdigest()


    def put(path, data):
        with Path(path).open("x", encoding="utf-8") as stream:
            stream.write(data)


    def record(path, data):
        put(path, json.dumps(data, indent=2, sort_keys=True) + "\n")


    def preflight():
        demand(os.geteuid() != 0, "Root execution forbidden")
        demand(platform.system() == "Darwin" and platform.machine() == "arm64",
               "Requires inspected arm64 macOS runtime")
        demand(sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode,
               "Requires -I -S -B")
        demand(Path(sys.executable).resolve() == Path(PYTHON).resolve(), "Interpreter drift")
        demand(sys.version_info[:3] == (3, 12, 0)
               and ssl.OPENSSL_VERSION == "OpenSSL 3.0.11 19 Sep 2023", "Version drift")
        demand(ssl.__file__ == PYROOT + "/lib/python3.12/ssl.py"
               and _ssl.__file__ == PYROOT + "/lib/python3.12/lib-dynload/_ssl.cpython-312-darwin.so",
               "Imported SSL module path drift")
        demand(ROOT.parent == Path('/private/tmp') and ROOT.name.startswith(
            'flowforge-b2-a02-python-tls-'), "Unexpected evidence location")
        for p in [ROOT, ROOT / "empty-modules", ROOT / "empty-engines", ROOT / "empty-ca-dir"]:
            st = p.lstat()
            demand(stat.S_ISDIR(st.st_mode) and st.st_uid == os.getuid()
                   and stat.S_IMODE(st.st_mode) == 0o700, "Unsafe private directory")
            if p != ROOT:
                demand(not any(p.iterdir()), "Configuration directory not empty")
        demand((ROOT / "openssl.cnf").read_bytes() == b"", "Nonempty OpenSSL config")
        identities = {p: digest(p) for p in PINS}
        demand(identities == PINS, "Pinned input identity drift")
        return identities


    def cert_fingerprints(context):
        return sorted(hashlib.sha256(c).hexdigest()
                      for c in context.get_ca_certs(binary_form=True))


    def expected_roots(path):
        text = Path(path).read_text()
        certs = re.findall(r"-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----",
                           text, re.S)
        demand(bool(certs), "CA bundle has no PEM certificate")
        return sorted(hashlib.sha256(ssl.PEM_cert_to_DER_cert(c)).hexdigest() for c in certs)


    def worker(config):
        """One process, one numeric TCP connect, one HTTP dispatch, no retry path."""
        result = {"name": config["name"], "status": "NOT_RUN", "connect_attempts": [],
                  "dispatches": 0, "dns_calls": [], "body_bytes": 0,
                  "header_bytes": 0, "response_bytes_received": 0}
        started = time.monotonic()
        raw = secure = None
        code = 30
        try:
            result["identities"] = preflight()
            result["environment"] = dict(os.environ)
            result["openssl"] = ssl.OPENSSL_VERSION
            # Proxies and SSL_CERT_* supplied to the process were erased at bootstrap.
            # A deliberate FILE-default positive control is the only exception below.
            def no_dns(*args, **kwargs):
                result["dns_calls"].append(repr(args))
                raise Blocked("DNS forbidden")
            for name in ("getaddrinfo", "gethostbyname", "gethostbyname_ex", "gethostbyaddr"):
                setattr(socket, name, no_dns)
            demand(config["host"] == "localhost" and config["ip"] == "127.0.0.1"
                   and 1024 <= config["port"] <= 65535
                   and re.fullmatch(r"/fixture/[a-f0-9]{24}", config["path"]),
                   "DESTINATION_DENIED")
            if config["name"] == "competing_default":
                # Deliberately poison OpenSSL's FILE-default path in this probe only.
                # A default-loading regression must then trust the competing issuer.
                os.environ["SSL_CERT_FILE"] = str(ROOT / "other.pem")
                os.environ["SSL_CERT_DIR"] = str(ROOT / "empty-ca-dir")
                result["deliberate_default_path_probe"] = dict(os.environ)
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
            context.verify_mode = ssl.CERT_REQUIRED
            context.check_hostname = True
            context.hostname_checks_common_name = False
            context.minimum_version = ssl.TLSVersion.TLSv1_2
            context.set_alpn_protocols(["http/1.1"])
            result["ca_before"] = cert_fingerprints(context)
            demand(result["ca_before"] == [], "Unexpected initial trust anchors")
            if config.get("default_control"):
                # This labelled control is deliberately NOT the candidate client.
                os.environ["SSL_CERT_FILE"] = config["ca"]
                os.environ["SSL_CERT_DIR"] = str(ROOT / "empty-ca-dir")
                context.load_default_certs()
            else:
                context.load_verify_locations(cafile=config["ca"])
            result["ca_after"] = cert_fingerprints(context)
            demand(result["ca_after"] == expected_roots(config["ca"]), "Trust inventory drift")
            result["context"] = {"verify_mode": int(context.verify_mode),
                                 "check_hostname": context.check_hostname,
                                 "hostname_checks_common_name": context.hostname_checks_common_name,
                                 "minimum_version": int(context.minimum_version),
                                 "default_control": bool(config.get("default_control")),
                                 "capath": None, "keylog_filename": context.keylog_filename,
                                 "store_stats": context.cert_store_stats()}
            deadline = started + config["budget"]

            def remaining():
                left = deadline - time.monotonic()
                if left <= 0:
                    raise TimeoutError("TOTAL_DEADLINE")
                return left

            raw = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            raw.settimeout(remaining())
            result["connect_attempts"].append([config["ip"], config["port"]])
            raw.connect((config["ip"], config["port"]))
            demand(raw.getpeername() == ("127.0.0.1", config["port"]), "Peer drift")
            secure = context.wrap_socket(raw, server_hostname="localhost",
                                         do_handshake_on_connect=False)
            raw = None
            secure.settimeout(remaining())
            secure.do_handshake()
            result["tls_version"] = secure.version()
            result["verification"] = "CHAIN_AND_HOSTNAME_ACCEPTED"
            request = ("GET " + config["path"] + " HTTP/1.1\r\nHost: localhost\r\n"
                       "Connection: close\r\nAccept-Encoding: identity\r\n\r\n").encode("ascii")
            secure.settimeout(remaining())
            result["dispatches"] += 1
            secure.sendall(request)

            def receive(count):
                secure.settimeout(remaining())
                data = secure.recv(count)
                result["response_bytes_received"] += len(data)
                remaining()
                return data

            incoming = bytearray()
            while b"\r\n\r\n" not in incoming:
                part = receive(1024)
                if not part:
                    raise Rejected("INCOMPLETE_HEADERS")
                incoming.extend(part)
                result["header_bytes"] = len(incoming)
                if len(incoming) > HEADER_LIMIT:
                    raise Rejected("HEADER_LIMIT")
            headers, initial = bytes(incoming).split(b"\r\n\r\n", 1)
            result["header_bytes"] = len(headers) + 4
            lines = headers.split(b"\r\n")
            status_fields = lines[0].split(b" ", 2)
            if len(status_fields) < 2 or status_fields[0] != b"HTTP/1.1":
                raise Rejected("BAD_STATUS")
            if status_fields[1].startswith(b"3"):
                raise Rejected("REDIRECT_DENIED")
            if status_fields[1] != b"200":
                raise Rejected("HTTP_STATUS")
            fields = {}
            for line in lines[1:]:
                if b":" not in line or line[:1] in (b" ", b"\t"):
                    raise Rejected("BAD_HEADER")
                key, value = line.split(b":", 1)
                key, value = key.lower(), value.strip()
                if key in fields:
                    raise Rejected("DUPLICATE_HEADER")
                fields[key] = value
            # Minimal metadata policy: reject chunked/unknown framing rather than
            # implementing another streaming decoder. Never decompress a response.
            if b"transfer-encoding" in fields:
                raise Rejected("CHUNKED_DENIED")
            if fields.get(b"content-encoding", b"identity") != b"identity":
                raise Rejected("COMPRESSION_DENIED")
            length = fields.get(b"content-length", b"")
            if not length.isdigit():
                raise Rejected("LENGTH_REQUIRED")
            size = int(length)
            if size > BODY_LIMIT:
                raise Rejected("BODY_LIMIT")
            body = bytearray(initial)
            result["body_bytes"] = len(body)
            while len(body) <= size:
                part = receive(min(8192, size + 1 - len(body)))
                if not part:
                    break
                body.extend(part)
                result["body_bytes"] = len(body)
                if len(body) > size or len(body) > BODY_LIMIT:
                    raise Rejected("BODY_LIMIT_OR_FRAMING")
            result["body_bytes"] = len(body)
            if len(body) != size:
                raise Rejected("BODY_LIMIT_OR_FRAMING")
            if bytes(body) != BODY:
                raise Rejected("BODY_MISMATCH")
            result["status"], code = "PASS_FUNCTIONAL_ONLY", 0
        except ssl.SSLCertVerificationError as error:
            result.update(status="FAIL", reason="CERTIFICATE_REJECTED",
                          verify_code=error.verify_code, verify_message=error.verify_message)
            code = 20
        except (ssl.SSLError, FileNotFoundError) as error:
            result.update(status="FAIL", reason="TLS_OR_CA_LOAD_REJECTED", detail=str(error))
            code = 21
        except (TimeoutError, socket.timeout) as error:
            result.update(status="FAIL", reason="TOTAL_DEADLINE", detail=str(error))
            code = 24
        except Rejected as error:
            result.update(status="FAIL", reason=str(error))
            code = 22
        except Blocked as error:
            result.update(status="BLOCKED", reason=str(error))
            code = 23
        except Exception as error:
            result.update(status="FAIL", reason=type(error).__name__, detail=str(error))
        finally:
            for item in (secure, raw):
                if item is not None:
                    item.close()
            result["elapsed_seconds"] = time.monotonic() - started
            result["exit_code"] = code
            record(ROOT / (config["name"] + ".result.json"), result)
        return code


    def tool(name, args):
        env = dict(ENV)
        env["RANDFILE"] = str(ROOT / "random-seed")
        started, exit_code, failure = time.monotonic(), None, None
        try:
            with (ROOT / (name + ".stdout")).open("xb") as output, \
                    (ROOT / (name + ".stderr")).open("xb") as error:
                record(ROOT / (name + ".command.json"), {"argv": [OPENSSL, *args], "env": env})
                completed = subprocess.run([OPENSSL, *args], env=env, stdin=subprocess.DEVNULL,
                                           stdout=output, stderr=error, timeout=20)
                exit_code = completed.returncode
            demand(exit_code == 0, "Fixture tool failed: " + name)
        except Exception as error:
            failure = repr(error)
            raise Blocked("Fixture setup unavailable: " + name + ": " + failure) from error
        finally:
            record(ROOT / (name + ".exit.json"), {"exit_code": exit_code, "failure": failure,
                   "elapsed_seconds": time.monotonic() - started})


    def make_certificates(trap_port):
        # ca -startdate/-enddate creates an actually expired fixture without changing
        # clocks. Unsupported local tool syntax blocks setup, never skips the case.
        for ca in ("root", "other"):
            cfg = ROOT / (ca + ".cnf")
            put(cfg, "[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ca\n"
                "[dn]\nCN=FlowForge Offline " + ca + "\n[ca]\n"
                "basicConstraints=critical,CA:true,pathlen:1\n"
                "keyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n")
            tool(ca, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-sha256",
                      "-days", "2", "-config", str(cfg), "-keyout", str(ROOT / (ca + ".key")),
                      "-out", str(ROOT / (ca + ".pem"))])
        put(ROOT / "index", "")
        put(ROOT / "serial", "1000\n")
        (ROOT / "issued").mkdir(mode=0o700)
        ca_cfg = ROOT / "signing.cnf"
        put(ca_cfg, "[ca]\ndefault_ca=sign\n[sign]\ndatabase=" + str(ROOT / "index") +
            "\nserial=" + str(ROOT / "serial") + "\nnew_certs_dir=" + str(ROOT / "issued") +
            "\ncertificate=" + str(ROOT / "root.pem") + "\nprivate_key=" + str(ROOT / "root.key") +
            "\ndefault_md=sha256\ndefault_days=1\npolicy=policy\nunique_subject=no\n"
            "[policy]\ncommonName=supplied\n")
        definitions = [("intermediate", "root", True, "localhost"),
                       ("good", "root", False, "localhost"),
                       ("wrongname", "root", False, "wrong.invalid"),
                       ("competing", "other", False, "localhost"),
                       ("incomplete", "intermediate", False, "localhost"),
                       ("expired", "root", False, "localhost")]
        for name, issuer, is_ca, hostname in definitions:
            cfg = ROOT / (name + "-req.cnf")
            ext = ROOT / (name + "-ext.cnf")
            put(cfg, "[req]\nprompt=no\ndistinguished_name=dn\n[dn]\nCN=" + name + "\n")
            extensions = ("basicConstraints=critical,CA:true,pathlen:0\n"
                          "keyUsage=critical,keyCertSign,cRLSign\n" if is_ca else
                          "basicConstraints=critical,CA:false\n"
                          "keyUsage=critical,digitalSignature,keyEncipherment\n"
                          "extendedKeyUsage=serverAuth\nsubjectAltName=DNS:" + hostname + "\n"
                          "authorityInfoAccess=caIssuers;URI:http://127.0.0.1:" + str(trap_port) +
                          "/issuer,OCSP;URI:http://127.0.0.1:" + str(trap_port) + "/ocsp\n"
                          "crlDistributionPoints=URI:http://127.0.0.1:" + str(trap_port) + "/crl\n")
            put(ext, "[extensions]\n" + extensions)
            tool(name + "-csr", ["req", "-new", "-newkey", "rsa:2048", "-nodes", "-config",
                                 str(cfg), "-keyout", str(ROOT / (name + ".key")),
                                 "-out", str(ROOT / (name + ".csr"))])
            if name == "expired":
                tool(name + "-sign", ["ca", "-batch", "-notext", "-config", str(ca_cfg),
                     "-in", str(ROOT / (name + ".csr")), "-out", str(ROOT / (name + ".pem")),
                     "-startdate", "20000101000000Z", "-enddate", "20000102000000Z",
                     "-extfile", str(ext), "-extensions", "extensions"])
            else:
                tool(name + "-sign", ["x509", "-req", "-sha256", "-days", "1",
                     "-in", str(ROOT / (name + ".csr")), "-out", str(ROOT / (name + ".pem")),
                     "-CA", str(ROOT / (issuer + ".pem")), "-CAkey", str(ROOT / (issuer + ".key")),
                     "-set_serial", "0x" + os.urandom(12).hex(),
                     "-extfile", str(ext), "-extensions", "extensions"])
            tool(name + "-inspect", ["x509", "-in", str(ROOT / (name + ".pem")), "-text", "-noout"])
        put(ROOT / "complete.pem", (ROOT / "incomplete.pem").read_text() +
            (ROOT / "intermediate.pem").read_text())
        put(ROOT / "empty.pem", "")
        put(ROOT / "malformed.pem", "not a certificate\n")


    class Fixture:
        def __init__(self, cert=None, mode="good"):
            self.mode, self.context = mode, None
            self.stop = threading.Event()
            self.events, self.connections, self.dispatches = [], 0, 0
            self.active, self.error, self.thread, self.sock = None, None, None, None
            try:
                self.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
                self.sock.bind(("127.0.0.1", 0))
                demand(self.sock.getsockname()[0] == "127.0.0.1"
                       and self.sock.getsockname()[1] >= 1024, "Listener scope")
                self.port = self.sock.getsockname()[1]
                self.sock.listen(4)
                self.sock.settimeout(0.1)
                if cert:
                    self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
                    self.context.minimum_version = ssl.TLSVersion.TLSv1_2
                    self.context.load_cert_chain(str(ROOT / (cert + ".pem")),
                        str(ROOT / (("incomplete" if cert == "complete" else cert) + ".key")))
                    self.context.set_servername_callback(self.sni)
                self.thread = threading.Thread(target=self.run, daemon=True)
                self.thread.start()
            except BaseException as error:
                if self.sock:
                    self.sock.close()
                if isinstance(error, PermissionError):
                    raise Blocked("Owned loopback fixture unavailable; no bypass permitted") from error
                raise

        def sni(self, connection, name, context):
            self.events.append({"sni": name})

        def run(self):
            while not self.stop.is_set():
                conn = None
                try:
                    conn, peer = self.sock.accept()
                    self.active = conn
                    self.connections += 1
                    self.events.append({"peer": list(peer)})
                    conn.settimeout(1.0)
                    if not self.context:
                        conn.recv(4096)
                        continue
                    conn = self.context.wrap_socket(conn, server_side=True)
                    self.active = conn
                    request = bytearray()
                    while b"\r\n\r\n" not in request and len(request) <= HEADER_LIMIT:
                        piece = conn.recv(1024)
                        if not piece:
                            break
                        request.extend(piece)
                    if b"\r\n\r\n" not in request:
                        continue
                    self.dispatches += 1
                    self.events.append({"request": bytes(request).decode("ascii", "replace")})
                    if self.mode == "slow_headers":
                        for byte in b"HTTP/1.1 200 OK\r\n":
                            if self.stop.wait(0.15):
                                break
                            conn.sendall(bytes([byte]))
                    elif self.mode == "redirect":
                        conn.sendall(b"HTTP/1.1 302 Found\r\nLocation: https://not-allowed.invalid/\r\nContent-Length: 0\r\n\r\n")
                    elif self.mode == "chunked":
                        conn.sendall(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n1\r\nx\r\n0\r\n\r\n")
                    elif self.mode == "headers":
                        conn.sendall(b"HTTP/1.1 200 OK\r\nX-Large: " + b"x" * (HEADER_LIMIT + 1))
                    elif self.mode == "oversized":
                        conn.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: " +
                                     str(BODY_LIMIT + 1).encode() + b"\r\n\r\n")
                    elif self.mode == "overflow":
                        conn.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 1\r\n\r\nxx")
                    elif self.mode == "stream_overflow":
                        conn.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: " +
                                     str(BODY_LIMIT).encode() + b"\r\n\r\n")
                        conn.sendall(b"x" * (BODY_LIMIT + 1))
                    elif self.mode == "disconnect":
                        pass
                    elif self.mode == "slow_body":
                        conn.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n")
                        for _ in range(100):
                            if self.stop.wait(0.15):
                                break
                            conn.sendall(b"x")
                    else:
                        conn.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: " +
                                     str(len(BODY)).encode() + b"\r\n\r\n" + BODY)
                except (ssl.SSLError, TimeoutError, ConnectionError) as error:
                    self.events.append({"peer_error": type(error).__name__, "detail": str(error)})
                except OSError as error:
                    if not self.stop.is_set() and not isinstance(error, socket.timeout):
                        self.error = str(error)
                except Exception as error:
                    self.error = repr(error)
                finally:
                    if conn:
                        conn.close()
                    self.active = None

        def close(self):
            self.stop.set()
            active = self.active
            if active:
                try:
                    active.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
                active.close()
            self.sock.close()
            self.thread.join(3)
            demand(not self.thread.is_alive(), "Fixture thread did not stop")
            demand(self.error is None, "Fixture error: " + str(self.error))


    # name, certificate, CA file, response mode, expected exit, reason, verify code
    CASES = [
        ("valid_before", "good", "root", "good", 0, None, None),
        ("wrong_root", "good", "other", "good", 20, "CERTIFICATE_REJECTED", 20),
        ("wrong_hostname", "wrongname", "root", "good", 20, "CERTIFICATE_REJECTED", 62),
        ("expired", "expired", "root", "good", 20, "CERTIFICATE_REJECTED", 10),
        ("incomplete", "incomplete", "root", "good", 20, "CERTIFICATE_REJECTED", 20),
        ("complete_chain", "complete", "root", "good", 0, None, None),
        ("empty_ca", "good", "empty", "good", 21, "TLS_OR_CA_LOAD_REJECTED", None),
        ("missing_ca", "good", "missing", "good", 21, "TLS_OR_CA_LOAD_REJECTED", None),
        ("malformed_ca", "good", "malformed", "good", 21, "TLS_OR_CA_LOAD_REJECTED", None),
        ("default_positive", "competing", "other", "good", 0, None, None),
        ("competing_default", "competing", "root", "good", 20, "CERTIFICATE_REJECTED", 20),
        ("proxy_trap", "good", "root", "good", 0, None, None),
        ("redirect", "good", "root", "redirect", 22, "REDIRECT_DENIED", None),
        ("disallowed_host", "good", "root", "good", 23, "DESTINATION_DENIED", None),
        ("disallowed_ip", "good", "root", "good", 23, "DESTINATION_DENIED", None),
        ("disallowed_ipv6", "good", "root", "good", 23, "DESTINATION_DENIED", None),
        ("oversized_body", "good", "root", "oversized", 22, "BODY_LIMIT", None),
        ("overflow_body", "good", "root", "overflow", 22, "BODY_LIMIT_OR_FRAMING", None),
        ("stream_overflow", "good", "root", "stream_overflow", 22, "BODY_LIMIT_OR_FRAMING", None),
        ("chunked_body", "good", "root", "chunked", 22, "CHUNKED_DENIED", None),
        ("oversized_headers", "good", "root", "headers", 22, "HEADER_LIMIT", None),
        ("slow_headers", "good", "root", "slow_headers", 24, "TOTAL_DEADLINE", None),
        ("slow_body", "good", "root", "slow_body", 24, "TOTAL_DEADLINE", None),
        ("disconnect", "good", "root", "disconnect", 22, "INCOMPLETE_HEADERS", None),
        ("valid_after", "good", "root", "good", 0, None, None),
    ]


    def run_case(spec, trap):
        name, cert, ca, mode, expected, reason, verify_code = spec
        fixture = Fixture(cert, mode)
        result = None
        try:
            cfg = {"name": name, "host": "localhost", "ip": "127.0.0.1",
                   "port": fixture.port, "path": "/fixture/" + os.urandom(12).hex(),
                   "ca": str(ROOT / (ca + ".pem")), "budget": 0.8 if name.startswith("slow_") else 3.0,
                   "default_control": name == "default_positive"}
            if name == "disallowed_host":
                cfg["host"] = "not-allowed.invalid"
            if name == "disallowed_ip":
                cfg["ip"] = "192.0.2.1"
            if name == "disallowed_ipv6":
                cfg["ip"] = "::1"
            config_path = ROOT / (name + ".input.json")
            record(config_path, cfg)
            env = dict(ENV)
            env.update(SSL_CERT_FILE=str(ROOT / "other.pem"), SSL_CERT_DIR=str(ROOT / "empty-ca-dir"))
            for key in ("http_proxy", "https_proxy", "all_proxy", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"):
                env[key] = "http://127.0.0.1:" + str(trap.port)
            argv = [PYTHON, "-I", "-S", "-B", str(SCRIPT), "--worker", str(config_path)]
            record(ROOT / (name + ".command.json"), {"argv": argv, "environment": env})
            started, exit_code, failure = time.monotonic(), None, None
            try:
                with (ROOT / (name + ".stdout")).open("xb") as output, \
                        (ROOT / (name + ".stderr")).open("xb") as error:
                    completed = subprocess.run(argv, env=env, stdin=subprocess.DEVNULL,
                                               stdout=output, stderr=error, timeout=8)
                    exit_code = completed.returncode
            except Exception as error:
                failure = repr(error)
                raise
            finally:
                record(ROOT / (name + ".exit.json"), {"exit_code": exit_code, "failure": failure,
                       "elapsed_seconds": time.monotonic() - started})
            result = json.loads((ROOT / (name + ".result.json")).read_text())
            result["exit_code"] = completed.returncode
            verify(completed.returncode == expected, name + ": unexpected exit")
            verify(reason is None or result.get("reason") == reason, name + ": unexpected rejection")
            verify(verify_code is None or result.get("verify_code") == verify_code,
                   name + ": wrong certificate verification reason")
            no_connect = expected in (21, 23)
            wanted = 0 if no_connect else 1
            verify(len(result["connect_attempts"]) == wanted and result["dns_calls"] == [],
                   name + ": connect/DNS mismatch")
            want_dispatch = 0 if expected in (20, 21, 23) else 1
            verify(result["dispatches"] == want_dispatch, name + ": dispatch count")
            verify(result["elapsed_seconds"] <= cfg["budget"] + 0.5, name + ": deadline exceeded")
            if name == "stream_overflow":
                verify(result["body_bytes"] == BODY_LIMIT + 1, "Streaming byte-limit observation missing")
            result["case_status"] = "PASS_FUNCTIONAL_ONLY"
        finally:
            try:
                fixture.close()
            finally:
                record(ROOT / (name + ".server.json"), {"connections": fixture.connections,
                    "dispatches": fixture.dispatches, "events": fixture.events, "error": fixture.error,
                    "thread_alive": fixture.thread.is_alive()})
        verify(fixture.connections == wanted and fixture.dispatches == want_dispatch,
               name + ": server observed duplicate or missing dispatch")
        if wanted:
            verify([e["sni"] for e in fixture.events if "sni" in e] == ["localhost"],
                   name + ": unexpected SNI")
        verify(trap.connections == 1, name + ": auxiliary/proxy observation trap contacted")
        return result


    def main():
        summary = {"status": "NOT_RUN", "cases": [], "native_store_control": "NOT TESTED",
            "exclusive_native_root_exclusion": "NOT PROVEN",
            "auxiliary_fetch_exclusion": "NOT PROVEN",
            "limits": ["No system Keychain positive control or native trust changes.",
                       "Loopback trap observations do not prove absence of all OS network traffic.",
                       "Installed binary provenance and security freshness are not authenticated.",
                       "Chunked, compressed and unknown-length responses are rejected."]}
        trap = None
        attempted = []
        code = 2
        try:
            demand(len(sys.argv) == 1, "No operator target overrides allowed")
            summary["identities_before"] = preflight()
            summary["script_sha256"] = digest(SCRIPT)
            summary["python"] = sys.version
            summary["openssl"] = ssl.OPENSSL_VERSION
            summary["environment"] = dict(os.environ)
            trap = Fixture()
            # Prove the observation sink is live before any TLS case. This one
            # explicitly labelled healthcheck is not a candidate-client dispatch.
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
                probe.settimeout(1)
                probe.connect(("127.0.0.1", trap.port))
                probe.sendall(b"owned-loopback-sink-healthcheck")
            until = time.monotonic() + 1
            while trap.connections != 1 and time.monotonic() < until:
                time.sleep(0.01)
            demand(trap.connections == 1, "Observation sink healthcheck missing")
            make_certificates(trap.port)
            for spec in CASES:
                attempted.append(spec[0])
                summary["cases"].append(run_case(spec, trap))
            summary["default_file_control"] = "PASS_FUNCTIONAL_ONLY"
            summary["identities_after"] = preflight()
            demand(digest(SCRIPT) == summary["script_sha256"], "Script changed during run")
            summary["status"], code = "PASS_FUNCTIONAL_ONLY", 0
        except Blocked as error:
            summary.update(status="BLOCKED", failure=str(error))
        except Exception as error:
            summary.update(status="FAIL", failure=repr(error))
            code = 1
        finally:
            if trap:
                try:
                    trap.close()
                    verify(trap.connections == 1, "Late auxiliary/proxy contact")
                except Exception as error:
                    summary.update(status="FAIL", cleanup_failure=repr(error))
                    code = 1
                record(ROOT / "observation-trap.json", {"connections": trap.connections,
                       "events": trap.events, "healthcheck_connections": 1})
            completed = {x["name"] for x in summary["cases"]} if summary["cases"] else set()
            # Case results retain worker status as well as controller assertions.
            summary["not_run"] = [s[0] for s in CASES if s[0] not in attempted]
            summary["not_completed"] = [s[0] for s in CASES if s[0] not in completed]
            inventory = []
            try:
                for p in sorted(ROOT.rglob("*")):
                    st = p.lstat()
                    demand(not p.is_symlink() and st.st_uid == os.getuid(), "Unsafe evidence entry")
                    demand(stat.S_IMODE(st.st_mode) == (0o700 if p.is_dir() else 0o600),
                           "Unsafe evidence permissions")
                    if p.is_file():
                        inventory.append({"path": str(p.relative_to(ROOT)), "size": st.st_size,
                                          "sha256": digest(p)})
            except Exception as error:
                summary.update(status="FAIL", evidence_failure=repr(error))
                code = 1
            record(ROOT / "results.json", summary)
            inventory.append({"path": "results.json", "size": (ROOT / "results.json").stat().st_size,
                              "sha256": digest(ROOT / "results.json")})
            record(ROOT / "SHA256SUMS.json", inventory)
            print(summary["status"])
            print("Evidence:", ROOT)
            print("Inventory SHA256:", digest(ROOT / "SHA256SUMS.json"))
            print("Native-root and general auxiliary-fetch exclusions: NOT PROVEN")
        return code

    if WORKER:
        return worker(json.loads(Path(sys.argv[2]).read_text()))
    return main()


if __name__ == "__main__":
    raise SystemExit(_run())
