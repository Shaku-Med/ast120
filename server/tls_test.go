package main

import (
	"crypto/x509"
	"testing"
)

func TestSelfSignedTLSCoversOrigins(t *testing.T) {
	cfg, err := selfSignedTLS([]string{"https://192.168.1.20:8090", "https://localhost:8090"})
	if err != nil {
		t.Fatal(err)
	}
	cert, err := x509.ParseCertificate(cfg.Certificates[0].Certificate[0])
	if err != nil {
		t.Fatal(err)
	}
	if err := cert.VerifyHostname("192.168.1.20"); err != nil {
		t.Errorf("IP not on certificate: %v", err)
	}
	if err := cert.VerifyHostname("localhost"); err != nil {
		t.Errorf("localhost not on certificate: %v", err)
	}
	if err := cert.VerifyHostname("example.com"); err == nil {
		t.Error("certificate should not cover hosts outside the origin list")
	}
}

func TestSelfSignedTLSNeedsAHost(t *testing.T) {
	if _, err := selfSignedTLS(nil); err == nil {
		t.Error("expected an error with no origins")
	}
}
