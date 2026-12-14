package preview

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"encoding/json"
	"encoding/xml"
	"io"
	"net/http"
	"os"
	"path"
	"sort"
	"strconv"
	"strings"
)

// Summaries never extract entries or resolve external relationships. Bound both
// inflated input (including skipped entries) and the visible result.
const maxInflated = 32 << 20
const maxRows = 2000

type section struct {
	Name string     `json:"name"`
	Rows [][]string `json:"rows"`
}
type report struct {
	Sections    []*section `json:"sections"`
	Truncated   bool       `json:"truncated"`
	rows, bytes int
}

func (d *report) add(name string) *section {
	s := &section{Name: name, Rows: [][]string{}}
	d.Sections = append(d.Sections, s)
	return s
}
func (d *report) row(s *section, cells ...string) {
	if d.Truncated {
		return
	}
	d.rows++
	for _, v := range cells {
		d.bytes += len(v) + 4
	}
	if d.rows > maxRows || d.bytes > 2<<20 || len(cells) > 512 {
		d.Truncated = true
		return
	}
	if len(cells) > 0 {
		s.Rows = append(s.Rows, cells)
	}
}

func summary(w http.ResponseWriter, f *os.File, e entry) error {
	if (e.Kind != "archive" && e.Kind != "office") || e.Size > 128<<20 {
		return denied
	}
	var d report
	name := strings.ToLower(e.Path)
	ext := path.Ext(name)
	if ext == ".tar" || ext == ".gz" || ext == ".tgz" {
		var src io.Reader = f
		if ext != ".tar" {
			g, err := gzip.NewReader(f)
			if err != nil {
				return err
			}
			defer g.Close()
			if ext == ".gz" && !strings.HasSuffix(name, ".tar.gz") {
				file := g.Name
				if file == "" {
					file = strings.TrimSuffix(path.Base(e.Path), path.Ext(e.Path))
				}
				n, err := io.Copy(io.Discard, io.LimitReader(g, maxInflated+1))
				if err != nil {
					return err
				}
				d.row(d.add("GZIP"), file, strconv.FormatInt(n, 10))
				d.Truncated = n > maxInflated
				return output(w, &d)
			}
			src = g
		}
		budget := &io.LimitedReader{R: src, N: maxInflated}
		a := tar.NewReader(budget)
		s := d.add("TAR")
		for !d.Truncated {
			hdr, err := a.Next()
			if budget.N == 0 {
				d.Truncated = true
				break
			}
			if err == io.EOF {
				break
			}
			if err != nil {
				return err
			}
			d.row(s, hdr.Name, strconv.FormatInt(hdr.Size, 10))
		}
	} else {
		z, err := zip.NewReader(f, e.Size)
		if err != nil {
			return err
		}
		if ext == ".zip" {
			s := d.add("ZIP")
			for _, item := range z.File {
				d.row(s, item.Name, strconv.FormatUint(item.UncompressedSize64, 10))
				if d.Truncated {
					break
				}
			}
		} else if err := office(&d, z, ext); err != nil {
			return err
		}
	}
	return output(w, &d)
}
func output(w http.ResponseWriter, d *report) error {
	if len(d.Sections) == 0 {
		return denied
	}
	w.Header().Set("Content-Type", "application/json")
	return json.NewEncoder(w).Encode(d)
}
func partNumber(name, prefix string) int {
	if !strings.HasPrefix(name, prefix) || !strings.HasSuffix(name, ".xml") {
		return 0
	}
	n, _ := strconv.Atoi(strings.TrimSuffix(strings.TrimPrefix(name, prefix), ".xml"))
	return n
}

func office(d *report, z *zip.Reader, ext string) error {
	files := map[int]*zip.File{}
	var shared *zip.File
	for _, f := range z.File {
		switch ext {
		case ".docx":
			if f.Name == "word/document.xml" {
				files[1] = f
			}
		case ".xlsx":
			if f.Name == "xl/sharedStrings.xml" {
				shared = f
			}
			if n := partNumber(f.Name, "xl/worksheets/sheet"); n > 0 {
				files[n] = f
			}
		case ".pptx":
			if n := partNumber(f.Name, "ppt/slides/slide"); n > 0 {
				files[n] = f
			}
		}
	}
	remaining := int64(maxInflated)
	var dictionary []string
	read := func(f *zip.File, section *section) error {
		if f.UncompressedSize64 > uint64(remaining) {
			return denied
		}
		src, err := f.Open()
		if err != nil {
			return err
		}
		defer src.Close()
		data, err := io.ReadAll(io.LimitReader(src, remaining+1))
		if err != nil || int64(len(data)) > remaining {
			return denied
		}
		remaining -= int64(len(data))
		dec := xml.NewDecoder(bytes.NewReader(data))
		var text strings.Builder
		var cells []string
		var inText, lookup bool
		for !d.Truncated {
			t, err := dec.Token()
			if err == io.EOF {
				break
			}
			if err != nil {
				return err
			}
			switch v := t.(type) {
			case xml.StartElement:
				switch v.Name.Local {
				case "t", "v":
					inText = true
				case "si", "p":
					text.Reset()
				case "c":
					text.Reset()
					lookup = false
					for _, a := range v.Attr {
						if a.Name.Local == "t" {
							lookup = a.Value == "s"
						}
						if a.Name.Local == "r" {
							col := 0
							for _, c := range a.Value {
								if c < 'A' || c > 'Z' {
									break
								}
								col = 26*col + int(c-'A') + 1
								if col > 512 {
									return denied
								}
							}
							for len(cells) < col-1 {
								cells = append(cells, "")
							}
						}
					}
				}
			case xml.CharData:
				if inText {
					text.Write(v)
				}
			case xml.EndElement:
				switch v.Name.Local {
				case "t", "v":
					inText = false
				case "si":
					if len(dictionary) >= 200000 {
						return denied
					}
					dictionary = append(dictionary, text.String())
				case "p":
					if section != nil && ext != ".xlsx" && text.Len() > 0 {
						d.row(section, text.String())
					}
				case "c":
					val := text.String()
					if lookup {
						n, err := strconv.Atoi(val)
						if err != nil || n < 0 || n >= len(dictionary) {
							return denied
						}
						val = dictionary[n]
					}
					cells = append(cells, val)
					if len(cells) > 512 {
						return denied
					}
				case "row":
					if section != nil && ext == ".xlsx" {
						d.row(section, cells...)
						cells = nil
					}
				}
			}
		}
		return nil
	}
	if shared != nil {
		if err := read(shared, nil); err != nil {
			return err
		}
	}
	var keys []int
	for k := range files {
		keys = append(keys, k)
	}
	sort.Ints(keys)
	for i, k := range keys {
		if i >= 100 || d.Truncated {
			d.Truncated = true
			break
		}
		part := files[k]
		if err := read(part, d.add(strings.TrimSuffix(path.Base(part.Name), ".xml"))); err != nil {
			return err
		}
	}
	return nil
}
