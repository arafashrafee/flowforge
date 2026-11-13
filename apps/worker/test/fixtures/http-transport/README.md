# Local TLS fixture

Self-signed test-only RSA key and certificate for api.example.com; no external credential or production trust. Generated with openssl req -x509, subjectAltName DNS:api.example.com, 36500 days. The fixture is trusted only by the test spy wrapping node:tls.connect. Production accepts no CA overrides. Certificate/name and untrusted-chain failures are tested using real local TLS handshakes.
