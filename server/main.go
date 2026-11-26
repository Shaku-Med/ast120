// Command server is the multiplayer world: rooms of players sharing one clock,
// with the physics run here and streamed to browsers over WebSocket.
package main

import (
	"errors"
	"flag"
	"fmt"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"ast120/sim"
)

var presetCount = len(sim.Presets())

// parseOrigins reads the allow list. Every entry must be a bare scheme://host[:port].
func parseOrigins(raw string) ([]string, error) {
	var out []string
	for _, o := range strings.Split(raw, ",") {
		o = strings.TrimSpace(o)
		if o == "" {
			continue
		}
		u, err := url.Parse(o)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.Path != "" || u.RawQuery != "" || u.User != nil {
			return nil, fmt.Errorf("bad origin %q, want scheme://host[:port]", o)
		}
		out = append(out, o)
	}
	if len(out) == 0 {
		return nil, errors.New("no origins")
	}
	return out, nil
}

// parseFlagEnv reads an on/off variable. Unset or "0" is off, "1" is on, and
// anything else stops the server rather than guessing.
func parseFlagEnv(name string) (bool, error) {
	switch v := os.Getenv(name); v {
	case "", "0":
		return false, nil
	case "1":
		return true, nil
	default:
		return false, fmt.Errorf("%s must be 0 or 1, got %q", name, v)
	}
}

const csp = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
	"img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

func secure(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Content-Security-Policy", csp)
		next.ServeHTTP(w, r)
	})
}

func main() {
	static := flag.String("static", "", "serve the built client from this directory (web/dist)")
	selfTLS := flag.Bool("tls", false, "serve HTTPS with a throwaway self-signed certificate for the origin hosts (LAN play, phone motion sensors)")
	flag.Parse()

	// Fail closed: without an explicit allow list nobody can connect, so refuse to start.
	raw, ok := os.LookupEnv("ORBITAL_ORIGINS")
	if !ok {
		log.Fatal("ORBITAL_ORIGINS is not set. Set it to the page origins allowed to connect, e.g. http://127.0.0.1:5173")
	}
	origins, err := parseOrigins(raw)
	if err != nil {
		log.Fatalf("ORBITAL_ORIGINS: %v", err)
	}
	addr := os.Getenv("ORBITAL_ADDR")
	if addr == "" {
		addr = "127.0.0.1:8090"
	}

	trustProxy, err := parseFlagEnv("ORBITAL_TRUST_PROXY")
	if err != nil {
		log.Fatal(err)
	}
	if trustProxy && *selfTLS {
		log.Fatal("ORBITAL_TRUST_PROXY is for a server behind a proxy; -tls is for serving directly. Use one.")
	}

	hub := NewHub(origins)
	hub.TrustProxy = trustProxy
	mux := http.NewServeMux()
	mux.Handle("/ws", hub)
	if *static != "" {
		dir, err := filepath.Abs(*static)
		if err != nil {
			log.Fatal(err)
		}
		if st, err := os.Stat(filepath.Join(dir, "index.html")); err != nil || st.IsDir() {
			log.Fatalf("-static %s has no index.html; run npm run build in web first", dir)
		}
		_ = mime.AddExtensionType(".webmanifest", "application/manifest+json")
		mux.Handle("/", secure(staticFiles(dir)))
	}

	srv := &http.Server{
		Addr:              addr,
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    8 << 10,
	}
	if *selfTLS {
		cfg, err := selfSignedTLS(origins)
		if err != nil {
			log.Fatalf("tls: %v", err)
		}
		srv.TLSConfig = cfg
		log.Printf("orbital server on https://%s (self-signed), %d origin(s) allowed", addr, len(origins))
		ln, err := net.Listen("tcp", addr)
		if err != nil {
			log.Fatal(err)
		}
		log.Fatal(srv.ServeTLS(newHTTPSOnly(ln, origins), "", ""))
	}
	log.Printf("orbital server on %s, %d origin(s) allowed", addr, len(origins))
	log.Fatal(srv.ListenAndServe())
}
