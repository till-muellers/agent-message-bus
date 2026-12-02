package overview

import (
	"context"

	"github.com/till-muellers/agent-message-bus/server/internal/auth"
	"github.com/till-muellers/agent-message-bus/server/internal/spaces"
)

// TopicSubscribers lists who an open topic of space reaches, the caller included, as
// participants with their presence in bus_list_participants order. Like the list tools it
// resolves the membership once and reads outside a transaction.
func (s *Service) TopicSubscribers(ctx context.Context, p auth.Principal, space, topic string) ([]spaces.Participant, error) {
	m, err := s.r.Resolve(ctx, s.q, p, space)
	if err != nil {
		return nil, err
	}
	ids, err := s.tp.SubscriberIDsFor(ctx, m, topic)
	if err != nil {
		return nil, err
	}
	return s.sp.ParticipantsAmong(ctx, m, ids)
}
