package main

import (
	"io/fs"
	"net/http"
	"path"
)

// noListing serves files from dir but never lists a folder: a folder without an
// index.html reads as not found instead of a page of file names.
type noListing struct{ fs http.FileSystem }

func (n noListing) Open(name string) (http.File, error) {
	f, err := n.fs.Open(name)
	if err != nil {
		return nil, err
	}
	st, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, err
	}
	if st.IsDir() {
		index, err := n.fs.Open(path.Join(name, "index.html"))
		if err != nil {
			f.Close()
			return nil, fs.ErrNotExist
		}
		index.Close()
	}
	return f, nil
}

func staticFiles(dir string) http.Handler {
	return http.FileServer(noListing{http.Dir(dir)})
}
