package main

import (
	"crypto/tls"
	"net"
	"net/http"
	"testing"
)

func TestPlainHTTPRedirectsToHTTPSOrigin(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	host := ln.Addr().String()
	origin := "https://" + host
	cfg, err := selfSignedTLS([]string{origin})
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{TLSConfig: cfg, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok")) })}
	go srv.ServeTLS(newHTTPSOnly(ln, []string{origin}), "", "")
	defer srv.Close()

	noFollow := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := noFollow.Get("http://" + host + "/anything")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusMovedPermanently || res.Header.Get("Location") != origin+"/" {
		t.Errorf("plain http: %d %q, want 301 to %s/", res.StatusCode, res.Header.Get("Location"), origin)
	}

	req, _ := http.NewRequest("GET", "http://"+host+"/", nil)
	req.Host = "evil.example"
	res, err = noFollow.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusBadRequest || res.Header.Get("Location") != "" {
		t.Errorf("foreign Host: %d %q, want 400 and no redirect", res.StatusCode, res.Header.Get("Location"))
	}

	secure := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}}
	res, err = secure.Get(origin + "/")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Errorf("https: %d, want 200", res.StatusCode)
	}
}
