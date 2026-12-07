package spaces

import (
	"context"

	"github.com/till-muellers/agent-message-bus/server/internal/platform/db"
)

// ParticipantsAmong is ParticipantsFor narrowed to the agents ids, in the same order and
// with the same presence; ids that are no participants of m's space are skipped.
func (s *Service) ParticipantsAmong(ctx context.Context, m Membership, ids []int64) ([]Participant, error) {
	ps, pids, err := listParticipants(ctx, s.db, m.SpaceID)
	if err != nil {
		return nil, err
	}
	among := make(map[int64]bool, len(ids))
	for _, id := range ids {
		among[id] = true
	}
	out := []Participant{}
	for i, id := range pids {
		if among[id] {
			out = append(out, s.withPresence(ps[i], id))
		}
	}
	return out, nil
}

// withPresence returns p, agent id, marked connected or offline since when.
func (s *Service) withPresence(p Participant, id int64) Participant {
	since, offline := s.ib.OfflineSince(id)
	p.Connected = !offline
	if offline {
		p.OfflineSince = db.Timestamp(since)
	}
	return p
}
