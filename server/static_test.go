package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestStaticFilesNeverListFolders(t *testing.T) {
	dir := t.TempDir()
	must := func(err error) {
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.WriteFile(filepath.Join(dir, "index.html"), []byte("home"), 0o600))
	must(os.Mkdir(filepath.Join(dir, "assets"), 0o700))
	must(os.WriteFile(filepath.Join(dir, "assets", "app.js"), []byte("js"), 0o600))
	srv := httptest.NewServer(staticFiles(dir))
	defer srv.Close()

	for path, want := range map[string]int{
		"/":              http.StatusOK,
		"/assets/app.js": http.StatusOK,
		"/assets/":       http.StatusNotFound,
		"/assets":        http.StatusNotFound,
		"/../secret":     http.StatusNotFound,
	} {
		res, err := http.Get(srv.URL + path)
		must(err)
		res.Body.Close()
		if res.StatusCode != want {
			t.Errorf("GET %s: status %d, want %d", path, res.StatusCode, want)
		}
	}
}
