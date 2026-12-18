package doc

import (
	"encoding/json"
	"os"
	"testing"
)

const fracVectors = "../../../protocol/testdata/frac-vectors.json"

type fracCase struct {
	A   string `json:"a"`
	B   string `json:"b"`
	Key string `json:"key"`
}

// The web client has its own copy of KeyBetween (web/src/sync/frac.ts). Both are checked against
// this file, so they cannot drift. Regenerate with FRAC_UPDATE=1 go test ./internal/doc -run FracVectors.
func TestFracVectors(t *testing.T) {
	pairs := [][2]string{{"", ""}, {"", "1"}, {"", "V"}, {"V", ""}, {"z", ""}, {"zz", ""}, {"V", "W"}, {"V", "k"}, {"1", "2"}, {"1", "11"},
		{"05", "1"}, {"0V", "1"}, {"Vz", "W"}, {"a", "a1"}, {"az", "b"}, {"A", "B"}, {"zV", ""}, {"", "01"}, {"y", "z"}, {"3", "4"}}
	if os.Getenv("FRAC_UPDATE") != "" {
		var out []fracCase
		for _, p := range pairs {
			k, err := KeyBetween(p[0], p[1])
			if err != nil {
				t.Fatalf("%v: %v", p, err)
			}
			out = append(out, fracCase{p[0], p[1], k})
		}
		b, _ := json.MarshalIndent(out, "", "  ")
		if err := os.WriteFile(fracVectors, append(b, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	b, err := os.ReadFile(fracVectors)
	if err != nil {
		t.Fatal(err)
	}
	var cases []fracCase
	if err := json.Unmarshal(b, &cases); err != nil || len(cases) == 0 {
		t.Fatalf("vectors: %v", err)
	}
	for _, c := range cases {
		k, err := KeyBetween(c.A, c.B)
		if err != nil || k != c.Key || !ValidKey(k) || (c.A != "" && k <= c.A) || (c.B != "" && k >= c.B) {
			t.Errorf("KeyBetween(%q,%q) = %q, %v; want %q", c.A, c.B, k, err, c.Key)
		}
	}
}
