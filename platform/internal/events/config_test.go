package events

// testConfig is one volcano, as a deployment would configure it, for the tests.
func testConfig() Config {
	return Config{Volcanoes: []Volcano{{ID: "volcano1", DisplayName: "Volcano 1", TimeZone: "Asia/Jakarta",
		Magnitude: Magnitude{Types: []string{"VTA", "VTB", "MP", "LF", "TECT"}, MLConstant: 1.4,
			PreFilter: [4]float64{0.5, 1, 45, 50}, WaterLevel: 60}}}}
}
