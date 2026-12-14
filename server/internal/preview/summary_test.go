package preview

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestSummaries(t *testing.T) {
	for _, tc := range []struct {
		ext, want string
		parts     map[string]string
	}{
		{"docx", "two words", map[string]string{"word/document.xml": "<p><r><t>two </t></r><r><t>words</t></r></p>"}},
		{"pptx", "Slide", map[string]string{"ppt/slides/slide2.xml": "<a:p><a:t>Slide</a:t></a:p>"}},
		{"xlsx", `["","value","12"]`, map[string]string{"xl/sharedStrings.xml": "<si><t>value</t></si>", "xl/worksheets/sheet1.xml": `<row><c r="B2" t="s"><v>0</v></c><c r="C2"><v>12</v></c></row>`}},
		{"zip", "one.txt", map[string]string{"one.txt": "secret content"}},
		{"tar.gz", "one.txt", nil}, {"gz", "one.txt", nil},
	} {
		t.Run(tc.ext, func(t *testing.T) {
			f, err := os.CreateTemp(t.TempDir(), "*."+tc.ext)
			if err != nil {
				t.Fatal(err)
			}
			defer f.Close()
			if tc.parts != nil {
				z := zip.NewWriter(f)
				for name, body := range tc.parts {
					part, err := z.Create(name)
					if err != nil {
						t.Fatal(err)
					}
					part.Write([]byte(body))
				}
				if err := z.Close(); err != nil {
					t.Fatal(err)
				}
			} else {
				gz := gzip.NewWriter(f)
				gz.Name = "one.txt"
				if tc.ext == "tar.gz" {
					tw := tar.NewWriter(gz)
					tw.WriteHeader(&tar.Header{Name: "one.txt", Size: 0})
					tw.Close()
				} else {
					gz.Write([]byte("secret content"))
				}
				gz.Close()
			}
			size, _ := f.Seek(0, 2)
			f.Seek(0, 0)
			w := httptest.NewRecorder()
			if err := summary(w, f, entry{Info: Info{Kind: kind(f.Name()), Path: f.Name(), Size: size}}); err != nil || !strings.Contains(w.Body.String(), tc.want) || strings.Contains(w.Body.String(), "secret content") {
				t.Fatal(err, w.Body.String())
			}
		})
	}
}
