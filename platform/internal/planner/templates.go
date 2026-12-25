package planner

// planTemplates are the plans the service offers to start from. Task offsets are days from the plan's start.
var planTemplates = []Template{
	{
		ID: "tpl-gnss-campaign", Title: "GNSS campaign", Kind: "gnss", DurationDays: 14,
		Description: "Occupy benchmarks with campaign receivers for at least two sessions each, then process baselines against the reference station.",
		Tasks: []TemplateTask{
			{Key: "prep", Title: "Check and charge receivers, update firmware", Kind: "task", OffsetDays: 0, DurationDays: 2, EstimateHours: 6, DependsOn: []string{}},
			{Key: "permit", Title: "Confirm access permits and escort", Kind: "admin", OffsetDays: 0, DurationDays: 3, EstimateHours: 2, DependsOn: []string{}},
			{Key: "occupy", Title: "Occupy benchmarks (two 8 h sessions each)", Kind: "field_survey", OffsetDays: 3, DurationDays: 6, EstimateHours: 48, DependsOn: []string{"prep", "permit"}},
			{Key: "process", Title: "Process baselines and compare with last campaign", Kind: "data_processing", OffsetDays: 9, DurationDays: 4, EstimateHours: 16, DependsOn: []string{"occupy"}},
			{Key: "report", Title: "Campaign report", Kind: "admin", OffsetDays: 14, DurationDays: 0, EstimateHours: 4, Milestone: true, DependsOn: []string{"process"}},
		},
		Equipment: []string{"Campaign GNSS receiver", "Choke-ring antenna", "Tripod and tribrach", "12 V battery", "Solar panel 50 W"},
		Risks:     []string{"Weather closes the access road", "Activity rises and the danger zone widens", "Receiver fails in the field"},
	},
	{
		ID: "tpl-station-service", Title: "Quarterly station service", Kind: "other", DurationDays: 10,
		Description: "Visit every station in turn: power, sensors, radio and site, with the maintenance checklists recorded on the way.",
		Tasks: []TemplateTask{
			{Key: "spares", Title: "Pack spares and consumables", Kind: "task", OffsetDays: 0, DurationDays: 1, EstimateHours: 3, DependsOn: []string{}},
			{Key: "visit", Title: "Service stations (power, sensors, radio, site)", Kind: "maintenance", OffsetDays: 1, DurationDays: 7, EstimateHours: 40, DependsOn: []string{"spares"}},
			{Key: "check", Title: "Check data completeness after the visits", Kind: "data_processing", OffsetDays: 8, DurationDays: 2, EstimateHours: 4, DependsOn: []string{"visit"}},
			{Key: "done", Title: "Service round complete", Kind: "admin", OffsetDays: 10, DurationDays: 0, EstimateHours: 1, Milestone: true, DependsOn: []string{"check"}},
		},
		Equipment: []string{"Spare batteries", "Charge controller", "Radio and antenna", "Cable kit", "Brush cutter"},
		Risks:     []string{"Access track washed out", "Spare parts out of stock"},
	},
	{
		ID: "tpl-gas-sampling", Title: "Gas sampling", Kind: "gas_sampling", DurationDays: 5,
		Description: "Direct sampling at fumaroles with evacuated bottles, field measurements, then laboratory analysis.",
		Tasks: []TemplateTask{
			{Key: "bottles", Title: "Prepare evacuated sampling bottles", Kind: "task", OffsetDays: 0, DurationDays: 1, EstimateHours: 4, DependsOn: []string{}},
			{Key: "safety", Title: "Safety briefing and gas masks check", Kind: "admin", OffsetDays: 0, DurationDays: 1, EstimateHours: 1, DependsOn: []string{}},
			{Key: "sample", Title: "Sample fumaroles and measure temperature", Kind: "field_survey", OffsetDays: 1, DurationDays: 2, EstimateHours: 16, DependsOn: []string{"bottles", "safety"}},
			{Key: "lab", Title: "Laboratory analysis", Kind: "data_processing", OffsetDays: 3, DurationDays: 2, EstimateHours: 10, DependsOn: []string{"sample"}},
			{Key: "results", Title: "Results reported", Kind: "admin", OffsetDays: 5, DurationDays: 0, EstimateHours: 2, Milestone: true, DependsOn: []string{"lab"}},
		},
		Equipment: []string{"Evacuated bottles", "Titanium tube", "Thermocouple", "Gas masks", "Portable multigas"},
		Risks:     []string{"High SO₂ concentration at the vent", "Sudden steam explosion"},
	},
}
