package overview_test

import (
	"encoding/json"
	"reflect"
	"testing"

	"github.com/till-muellers/agent-message-bus/server/internal/auth"
	"github.com/till-muellers/agent-message-bus/server/internal/platform/apperr"
	"github.com/till-muellers/agent-message-bus/server/internal/platform/apperr/apperrtest"
	"github.com/till-muellers/agent-message-bus/server/internal/tools"
)

// offline is a participant as bus_list_participants shows it when it never connected.
func offline(name, role string) string {
	return `{"connected":false,"name":"` + name + `","offlineSince":"` + started + `","role":"` + role + `"}`
}

func TestTopicSubscribers(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name   string
		setup  func(t *testing.T, w *world)
		caller func(w *world) auth.Principal
		topic  string
		want   string
	}{
		{name: "subscribers in participant order with presence, caller not subscribed", setup: devByWorkerWithLead,
			caller: func(w *world) auth.Principal { return w.peer }, topic: "dev",
			want: `[` + offline("lead", "leader") + `,` + offline("worker", "member") + `]`},
		{name: "the caller is listed when subscribed", setup: devByWorkerWithLead,
			caller: func(w *world) auth.Principal { return w.wkr }, topic: "dev",
			want: `[` + offline("lead", "leader") + `,` + offline("worker", "member") + `]`},
		{name: "a topic without subscribers lists nobody", setup: func(t *testing.T, w *world) {
			w.must(t, w.msg.CreateTopic(t.Context(), w.wkr, "demo", "dev"))
			w.must(t, w.msg.Unsubscribe(t.Context(), w.wkr, "demo", "dev"))
		}, caller: func(w *world) auth.Principal { return w.peer }, topic: "dev", want: `[]`},
		{name: "all lists every participant, a joined admin first", setup: func(t *testing.T, w *world) {
			w.must(t, w.sp.Join(t.Context(), w.ops, "demo"))
		}, caller: func(w *world) auth.Principal { return w.peer }, topic: "all", want: `[` + offline("ops", "admin") + `,` + demoParticipants[1:]},
		{name: "an unjoined admin may list and is no subscriber of all",
			caller: func(w *world) auth.Principal { return w.ops }, topic: "all", want: demoParticipants},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			w := newWorld(t)
			if tc.setup != nil {
				tc.setup(t, w)
			}
			res, err := w.subscribers(t, tc.caller(w), `{"space":"demo","topic":"`+tc.topic+`"}`)
			w.must(t, err)
			assertSameJSON(t, res, tc.want)
		})
	}
}

func TestTopicSubscribersGate(t *testing.T) {
	t.Parallel()
	lead := func(w *world) auth.Principal { return w.lead }
	tests := []struct {
		name   string
		caller func(w *world) auth.Principal
		args   string
		kind   apperr.Kind
		msg    string
	}{
		{"unknown topic", lead, `{"space":"demo","topic":"nope"}`, apperr.NotFound, "topic nope not found in space demo"},
		{"closed topic", lead, `{"space":"demo","topic":"old"}`, apperr.NotFound, "topic old not found in space demo"},
		{"unknown space", lead, `{"space":"nope","topic":"all"}`, apperr.NotFound, "space nope not found"},
		{"member token of another space", func(w *world) auth.Principal { return w.wkr }, `{"space":"beta","topic":"all"}`,
			apperr.Forbidden, "token is not valid for space beta"},
		{"leader that does not participate", func(w *world) auth.Principal { return w.lead2 }, `{"space":"demo","topic":"all"}`,
			apperr.Forbidden, "not a participant of space demo"},
		{"topic is required", lead, `{"space":"demo"}`, apperr.Invalid, "topic is required"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			w := newWorld(t)
			w.must(t, w.msg.CreateTopic(t.Context(), w.lead, "demo", "old"))
			w.must(t, w.msg.CloseTopic(t.Context(), w.lead, "demo", "old"))
			_, err := w.subscribers(t, tc.caller(w), tc.args)
			apperrtest.WantKind(t, err, tc.kind, tc.msg)
		})
	}
}

func TestTopicSubscribersHaveNoSideEffects(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	memberViewSetup(t, w)
	_, err := w.msg.SendDirect(t.Context(), w.lead, "demo", "worker", "hello", false)
	w.must(t, err)
	before := visibleState(t, w)
	for _, p := range []auth.Principal{w.wkr, w.peer, w.ops} {
		_, err := w.subscribers(t, p, `{"space":"demo","topic":"build"}`)
		w.must(t, err)
	}
	if after := visibleState(t, w); !reflect.DeepEqual(after, before) {
		t.Fatalf("state changed:\nbefore %v\nafter  %v", before, after)
	}
}

// devByWorkerWithLead: worker opens topic dev, lead subscribes to it.
func devByWorkerWithLead(t *testing.T, w *world) {
	w.must(t, w.msg.CreateTopic(t.Context(), w.wkr, "demo", "dev"))
	w.must(t, w.msg.Subscribe(t.Context(), w.lead, "demo", "dev"))
}

// subscribers calls bus_list_topic_subscribers as p with raw JSON args.
func (w *world) subscribers(t *testing.T, p auth.Principal, args string) (any, error) {
	t.Helper()
	return w.reg.Call(t.Context(), p, tools.BusListTopicSubscribers, json.RawMessage(args))
}

func assertSameJSON(t *testing.T, got any, want string) {
	t.Helper()
	g, err := json.Marshal(got)
	w := any(nil)
	if err == nil {
		err = json.Unmarshal([]byte(want), &w)
	}
	var gv any
	if err == nil {
		err = json.Unmarshal(g, &gv)
	}
	if err != nil || !reflect.DeepEqual(gv, w) {
		t.Fatalf("got %s (%v)\nwant %s", g, err, want)
	}
}
