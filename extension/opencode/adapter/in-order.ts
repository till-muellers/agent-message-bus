/** Runs opencode's asynchronous calls one after another, in the order the bus session made them. */
export interface InOrder {
	/** Queues the work; a failure goes to `failed` and what follows still runs. */
	add(work: () => Promise<unknown>, failed: (error: unknown) => void): void;
	/** Resolves once everything queued so far has run. */
	settled(): Promise<void>;
}

/** `ended` drops what has not run yet: opencode has unloaded the plugin. */
export function createInOrder(ended: AbortSignal): InOrder {
	let last = Promise.resolve();
	return {
		add(work, failed) {
			last = last.then(async () => {
				try {
					if (!ended.aborted) await work();
				} catch (error) {
					if (!ended.aborted) failed(error);
				}
			});
		},
		settled: () => last,
	};
}
