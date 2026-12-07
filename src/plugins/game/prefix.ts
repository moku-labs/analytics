/**
 * @file game plugin — the prefix of the plugin's own log events, shared by the log sink and the
 * error context, which both leave these lines out.
 */

/**
 * The prefix of the plugin's own log events (`analytics:packet`, `analytics:failed`): a line that
 * starts with it is never recorded and never goes into a context.
 *
 * @example
 * "analytics:packet".startsWith(ownLogPrefix); // true: the sink and the context skip the line
 */
export const ownLogPrefix = "analytics:";
