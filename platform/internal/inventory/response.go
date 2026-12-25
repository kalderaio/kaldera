package inventory

// Response is a channel's full instrument response, stage by stage, in the order the signal passes through them:
// the sensor (input units to V), analogue filters (V to V), the datalogger gain (V to COUNTS), then digital
// filters (COUNTS to COUNTS). It maps one to one onto StationXML 1.2 response stages.
type Response struct {
	InputUnits             string  `json:"input_units"` // e.g. M/S
	InputUnitsDescription  string  `json:"input_units_description,omitempty"`
	OutputUnits            string  `json:"output_units,omitempty"` // COUNTS when empty
	OutputUnitsDescription string  `json:"output_units_description,omitempty"`
	Sensitivity            float64 `json:"sensitivity"` // overall, counts per input unit
	Frequency              float64 `json:"frequency"`   // where Sensitivity holds
	// Polynomial replaces the sensitivity for a channel whose overall response is a polynomial (StationXML
	// InstrumentPolynomial); it is a stage of kind polynomial.
	Polynomial *Stage  `json:"polynomial,omitempty"`
	Stages     []Stage `json:"stages"`
}

// Stage kinds, one per StationXML stage element. A gain stage has only a StageGain.
const (
	StagePAZ          = "paz"
	StageCoefficients = "coefficients" // such as the datalogger's V to COUNTS, with no numerators
	StageFIR          = "fir"
	StagePolynomial   = "polynomial"
	StageGain         = "gain"
)

type Stage struct {
	Kind                   string  `json:"kind"`
	Name                   string  `json:"name,omitempty"`
	Description            string  `json:"description,omitempty"`
	InputUnits             string  `json:"input_units"`
	InputUnitsDescription  string  `json:"input_units_description,omitempty"`
	OutputUnits            string  `json:"output_units"`
	OutputUnitsDescription string  `json:"output_units_description,omitempty"`
	Gain                   float64 `json:"gain"` // 0 for polynomial stages, which have none
	GainFrequency          float64 `json:"gain_frequency"`

	// Poles and zeros: Transfer is "LAPLACE (RADIANS/SECOND)", "LAPLACE (HERTZ)" or "DIGITAL (Z-TRANSFORM)".
	// Coefficients: Transfer is "ANALOG (RADIANS/SECOND)", "ANALOG (HERTZ)" or "DIGITAL".
	Transfer               string       `json:"transfer,omitempty"`
	NormalizationFactor    float64      `json:"normalization_factor,omitempty"`
	NormalizationFrequency float64      `json:"normalization_frequency,omitempty"`
	Zeros                  [][2]float64 `json:"zeros,omitempty"`
	Poles                  [][2]float64 `json:"poles,omitempty"`

	Numerators   []float64 `json:"numerators,omitempty"`
	Denominators []float64 `json:"denominators,omitempty"`

	// FIR: Symmetry is NONE, ODD or EVEN; for ODD and EVEN only the unique half of the coefficients is stored.
	// Polynomial: the coefficients from order 0 up.
	Symmetry      string         `json:"symmetry,omitempty"`
	Coefficients  []float64      `json:"coefficients,omitempty"`
	Approximation *Approximation `json:"approximation,omitempty"`

	// Decimation, for digital stages.
	Decimation *Decimation `json:"decimation,omitempty"`
}

// Approximation is where a polynomial holds (MACLAURIN is the only StationXML type).
type Approximation struct {
	Type           string  `json:"type"`
	FrequencyLower float64 `json:"frequency_lower"`
	FrequencyUpper float64 `json:"frequency_upper"`
	Lower          float64 `json:"lower"`
	Upper          float64 `json:"upper"`
	MaximumError   float64 `json:"maximum_error"`
}

// Decimation describes a digital stage's sampling. Delay and Correction are in seconds.
type Decimation struct {
	InputSampleRate float64 `json:"input_sample_rate"`
	Factor          int     `json:"factor"`
	Offset          int     `json:"offset"`
	Delay           float64 `json:"delay"`
	Correction      float64 `json:"correction"`
}
