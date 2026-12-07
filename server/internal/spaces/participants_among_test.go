package spaces

import (
	"context"
	"reflect"
	"testing"
	"time"
)

func TestParticipantsAmong(t *testing.T) {
	t.Parallel()
	offline := "2026-11-12T09:00:00Z"
	tests := []struct {
		name  string
		among []string
		want  map[string]string // name → "connected" or offlineSince
	}{
		{name: "nobody", want: map[string]string{}},
		{name: "keeps participant order and presence", among: []string{"peer", "lead"},
			want: map[string]string{"lead": offline, "peer": "connected"}},
		{name: "ignores agents that are no participants", among: []string{"worker", "outsider"},
			want: map[string]string{"worker": offline}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t, nil, nil)
			stub := presenceStub{Service: e.inbox, connected: map[int64]bool{}}
			e.svc = NewService(e.db, NewResolver(e.auth), e.auth, stub, time.Now, Hooks{})
			lead := leader(t, e, 1, "lead")
			mustCreate(t, e, lead, "alpha")
			worker, _ := inviteMember(t, e, lead, "alpha", "worker")
			peer, _ := inviteMember(t, e, lead, "alpha", "peer")
			ids := map[string]int64{"lead": lead.AgentID, "worker": worker.AgentID, "peer": peer.AgentID, "outsider": 999}
			stub.connected[peer.AgentID] = true
			among := make([]int64, 0, len(tc.among))
			for _, n := range tc.among {
				among = append(among, ids[n])
			}
			m, err := NewResolver(e.auth).Resolve(context.Background(), e.db, worker, "alpha")
			if err != nil {
				t.Fatalf("Resolve: %v", err)
			}
			ps, err := e.svc.ParticipantsAmong(context.Background(), m, among)
			if err != nil {
				t.Fatalf("ParticipantsAmong: %v", err)
			}
			if got := presenceOf(ps); !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("presence = %v, want %v", got, tc.want)
			}
			if len(ps) > 1 && ps[0].Name != "lead" {
				t.Fatalf("order = %+v, want lead first", ps)
			}
		})
	}
}
