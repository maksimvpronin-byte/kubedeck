package kubectl

type BulkTarget struct {
	Name, Namespace string
	Labels          []string
}
type BulkPlan struct {
	Action  string
	Targets []BulkTarget
}

// Return indexes into the confirmed list. Keep the first occurrence of each
// group and the order inside it stable, even for interleaved namespaces.
func (p BulkPlan) Groups() [][]int {
	if len(p.Targets) == 0 || len(p.Targets) > 1000 {
		return nil
	}
	type group struct{ index, chars int }
	active := map[string]group{}
	var groups [][]int
	for i, t := range p.Targets {
		if t.Name == "" || len(t.Name) > 253 {
			return nil
		}
		var key string
		cost := 0
		switch p.Action {
		case "delete":
			key = t.Namespace
		case "label":
			for _, arg := range t.Labels {
				key += arg + "\x00"
				cost += len(arg) + 1
			}
		case "cordon", "uncordon", "drain":
		default:
			return nil
		}
		state, ok := active[key]
		size := len(t.Name) + 1
		if cost+size > 30000 {
			return nil
		}
		if !ok || len(groups[state.index]) >= 50 || state.chars+size > 8000 || state.chars+size+cost > 30000 {
			state = group{index: len(groups)}
			groups = append(groups, nil)
		}
		groups[state.index] = append(groups[state.index], i)
		state.chars += size
		active[key] = state
	}
	return groups
}
