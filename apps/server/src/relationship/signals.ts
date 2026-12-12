/**
 * Deterministic, explainable signals from one user message. Simple keyword rules (English + Hinglish);
 * they pace fictional content and tone, and are not a measure of real emotion.
 */
export interface MessageSignals {
  meaningful: boolean;
  disclosure: boolean;
  affection: boolean;
  distress: boolean;
  achievement: boolean;
  apology: boolean;
  /** User asked to slow down / keep it platonic. */
  comfortStop: boolean;
}

const has = (re: RegExp, t: string) => re.test(t);

export function analyzeMessage(text: string): MessageSignals {
  const t = text.toLowerCase();
  const words = t.split(/\s+/).filter(Boolean).length;
  return {
    meaningful: words >= 5 || (t.includes("?") && words >= 3),
    disclosure: has(
      /\b(i feel|i felt|i am scared|i'm scared|i worry|my (mom|mum|dad|papa|mummy|family|sister|brother|job|boss|friend|exam|life)|mujhe lagta|mera dil|meri (life|family|job)|main (sochta|sochti)|honestly|to be honest|sach (bataun|kahun))\b/,
      t,
    ),
    affection: has(/\b(miss(ed)? you|love you|luv u|cute|pyaar|yaad aa(i|yi|ti|ta)|you('re| are) (sweet|special)|tum (bahut )?(achhi|pyaari)|hug|jaan)\b/, t),
    distress: has(
      /\b(sad|upset|stress(ed)?|tension|anxious|anxiety|depress(ed)?|lonely|alone|akela|akeli|dukhi|ro (raha|rahi)|rona|cry(ing)?|bimar|unwell|sick|fever|hurt|bura lag|pareshan|tired of)\b/,
      t,
    ),
    achievement: has(
      /\b(got (the|a|my) (job|offer|internship|admission)|selected|promotion|promoted|passed|cleared|topped|won|jeet (gaya|gayi)|result (aaya|aa gaya)|offer letter|hired)\b/,
      t,
    ),
    apology: has(/\b(sorry|sry|busy tha|busy thi|was busy|late reply|der ho gayi|maaf)\b/, t),
    comfortStop: has(
      /\b(slow down|just friends|only friends|too much|stop flirting|not comfortable|uncomfortable|no romance|flirt mat|dheere|personal mat)\b/,
      t,
    ),
  };
}
