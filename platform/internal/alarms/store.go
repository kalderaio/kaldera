package alarms

import "github.com/openkaldera/kaldera/platform/internal/docstore"

type (
	tx = docstore.Tx
	// Store keeps the service's documents.
	Store = docstore.Store
)

func NewMemoryStore() Store { return docstore.NewMemory() }
