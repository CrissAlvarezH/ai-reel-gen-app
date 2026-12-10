// An error whose message is meant for him (in Spanish), with its HTTP status. The app's server answers it as it is;
// the account's web (ai-reel-gen-cloud, which copies shared/docs/) shows it because of `expose`.
export const bad = (message: string, status = 400) => Object.assign(new Error(message), {status, expose: true as const});
