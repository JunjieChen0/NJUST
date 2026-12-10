/**
 * Monotonic counters attached to every webview state push. The frontend uses
 * them to reject async state that arrives out of order.
 */
export class StateSequence {
	private globalSeq = 0
	private clineMessagesSeq = 0

	/**
	 * Pre-increment before the caller awaits: concurrent builders then receive
	 * distinct, monotonically ordered numbers even when they resolve out of
	 * order. Gaps are harmless (e.g. postStateWithoutClineMessages omits
	 * messages later).
	 */
	next(): { globalSeq: number; clineMessagesSeq: number } {
		this.globalSeq += 1
		this.clineMessagesSeq += 1
		return { globalSeq: this.globalSeq, clineMessagesSeq: this.clineMessagesSeq }
	}
}
