/**
 * Retries of a declined payment have to be over before the unpaid payment is
 * cancelled, which is the day before the next renewal: day 27 in February, the
 * shortest month. So the days between retries may not add up to more than this.
 */
export const MAX_RETRY_SPAN_DAYS = 27;
