package assistant

import (
	"os"
	"testing"

	"gopkg.in/yaml.v3"
)

// Classification evaluation: labelled events with their recorded evidence, scored for agreement with the analyst's
// type against the classifier alone. Agreement, not exact match, is the measure: top-1, top-2, Cohen's kappa, and
// agreement per confidence band.

type labelledCase struct {
	ID         string `yaml:"id"`
	Analyst    string `yaml:"analyst"`
	Classifier struct {
		SuggestedType string             `yaml:"suggested_type"`
		Confidence    float64            `yaml:"confidence"`
		Probabilities map[string]float64 `yaml:"probabilities"`
		Features      map[string]float64 `yaml:"features"`
	} `yaml:"classifier"`
	Neighbours []struct {
		Type string  `yaml:"type"`
		CC   float64 `yaml:"cc"`
	} `yaml:"neighbours"`
}

// evidenceOf is a case as classification_evidence summarises it.
func evidenceOf(c labelledCase) agreementIn {
	var items []map[string]any
	cc := map[string]float64{}
	for i, n := range c.Neighbours {
		id := c.ID + "-" + string(rune('a'+i))
		items = append(items, map[string]any{"id": id, "type": n.Type})
		cc[id] = n.CC
	}
	votes, _, reviewed := neighbourVotes(items, cc)
	in := agreementIn{classifier: c.Classifier.SuggestedType, classifierP: c.Classifier.Confidence, probs: c.Classifier.Probabilities,
		votes: votes, reviewed: reviewed, snr: c.Classifier.Features["snr"]}
	if len(votes) > 0 {
		in.vote, in.voteShare = votes[0].Code, votes[0].Share
	}
	return in
}

type agreementScore struct {
	N      int
	Top1   float64
	Top2   float64
	Kappa  float64
	ByBand map[string][2]int // agreeing, total
}

// scoreAgreement scores ranked suggestions against the analysts' types.
func scoreAgreement(truth []string, ranked [][]string, bands []string) agreementScore {
	s := agreementScore{N: len(truth), ByBand: map[string][2]int{}}
	if s.N == 0 {
		return s
	}
	top1, top2 := 0, 0
	predicted := map[string]int{}
	actual := map[string]int{}
	for i, want := range truth {
		r := ranked[i]
		first := ""
		if len(r) > 0 {
			first = r[0]
		}
		hit := first == want
		if hit {
			top1++
		}
		if hit || (len(r) > 1 && r[1] == want) {
			top2++
		}
		predicted[first]++
		actual[want]++
		if bands != nil {
			b := s.ByBand[bands[i]]
			b[1]++
			if hit {
				b[0]++
			}
			s.ByBand[bands[i]] = b
		}
	}
	n := float64(s.N)
	po := float64(top1) / n
	pe := 0.0
	for k, a := range actual {
		pe += float64(a) / n * float64(predicted[k]) / n
	}
	s.Top1, s.Top2 = po, float64(top2)/n
	if pe < 1 {
		s.Kappa = (po - pe) / (1 - pe)
	}
	return s
}

func rate(b [2]int) float64 {
	if b[1] == 0 {
		return -1
	}
	return float64(b[0]) / float64(b[1])
}

// TestEvalClassificationAgreement: the evidence's ranking must agree with the analysts at least as often as the
// classifier alone, and its confidence bands must be ordered (high agrees more often than medium, medium than low).
func TestEvalClassificationAgreement(t *testing.T) {
	b, err := os.ReadFile("testdata/eval/classification/labelled.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Cases []labelledCase `yaml:"cases"`
	}
	if err := yaml.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	if len(doc.Cases) < 20 {
		t.Fatalf("only %d labelled events", len(doc.Cases))
	}
	var truth, bands []string
	var evidence, baseline [][]string
	for _, c := range doc.Cases {
		in := evidenceOf(c)
		level, _ := ceiling(in)
		truth = append(truth, c.Analyst)
		bands = append(bands, level)
		evidence = append(evidence, rankCandidates(in))
		baseline = append(baseline, rankCandidates(agreementIn{classifier: in.classifier, classifierP: in.classifierP, probs: in.probs}))
	}
	ev := scoreAgreement(truth, evidence, bands)
	base := scoreAgreement(truth, baseline, nil)
	t.Logf("events %d", ev.N)
	t.Logf("classifier alone: top-1 %.2f, top-2 %.2f, kappa %.2f", base.Top1, base.Top2, base.Kappa)
	t.Logf("evidence:         top-1 %.2f, top-2 %.2f, kappa %.2f", ev.Top1, ev.Top2, ev.Kappa)
	for _, band := range []string{"high", "medium", "low"} {
		t.Logf("  %-6s agreed %d of %d", band, ev.ByBand[band][0], ev.ByBand[band][1])
	}
	if ev.Top1 < base.Top1 || ev.Kappa < base.Kappa {
		t.Errorf("the evidence agrees less than the classifier alone")
	}
	last := 2.0
	for _, band := range []string{"high", "medium", "low"} {
		r := rate(ev.ByBand[band])
		if r < 0 {
			continue
		}
		if r > last {
			t.Errorf("%s agrees more often (%.2f) than a higher band (%.2f)", band, r, last)
		}
		last = r
	}
}

func TestScoreAgreement(t *testing.T) {
	s := scoreAgreement([]string{"A", "B", "A", "B"}, [][]string{{"A"}, {"A", "B"}, {"A"}, {"B"}}, []string{"high", "low", "high", "low"})
	if s.Top1 != 0.75 || s.Top2 != 1 || s.ByBand["high"] != [2]int{2, 2} || s.ByBand["low"] != [2]int{1, 2} || s.Kappa != 0.5 {
		t.Errorf("%+v", s)
	}
}
