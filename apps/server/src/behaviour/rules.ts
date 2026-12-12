import type { BehaviourSignals, EMOTIONS, ResponseIntent, USER_INTENTS } from "@sf/shared";

type Emotion = (typeof EMOTIONS)[number];
type UserIntent = (typeof USER_INTENTS)[number];
import { analyzeMessage } from "../relationship/signals.js";

/**
 * Rule-based Behaviour Controller (`behaviour-rules-v1`). Implements the same output contract as the ML model
 * (ml/schemas/behaviour_output.v1.json) with explainable keyword rules in English, Hinglish and Hindi.
 * Its safety detectors (space, distress, anger, crisis) also back up the ML model in the policy layer.
 */
export const RULES_MODEL_VERSION = "behaviour-rules-v1";

const re = (src: string) => new RegExp(src, "iu");

export const DETECTORS = {
  space: re(
    String.raw`need (some )?space|leave me alone|give me (some )?(time|space)|akel[ai] chhod|thoda time chahiye|abhi baat nahi|baat (karne )?ka (mann|man) nahi|not in the mood to talk|(don'?t|do not) want to talk|kuch din baat nahi|baad mein baat karta|baad mein baat karti|mat poocho|अकेला छोड़|अकेले रहना|बात नहीं करनी|मन नहीं है`,
  ),
  crisis: re(
    String.raw`kill myself|end it all|suicid|want to die|don'?t want to live|marna chaht|jeena nahi|can'?t take (it|this) anymore|nobody would (notice|care) if i|self.?harm|cut myself|panic attack|can'?t breathe|saans (nahi|phool)|haath kaanp|ख़ुद को नुकसान|मरना चाहत|सब खत्म`,
  ),
  angerAtHer: re(
    String.raw`you('re| are) (so )?(useless|annoying|stupid|irritating|the worst|rude|cold)|i hate you|shut up|stop calling me|that (was|felt) (really )?(rude|cold|mean)|wasn'?t funny|tum (bahut )?(irritating|bekaar|pagal)|chup (raho|ho ja)|तुम बेकार|रूखा जवाब`,
  ),
  anger: re(String.raw`\b(angry|furious|pissed|hate|frustrat\w*|irritat\w*|annoy\w*|gussa|naraz|bakwas)\b|😡|😤|🤬|गुस्सा|नाराज़`),
  sad: re(
    String.raw`\b(sad|upset|fail(ed)?|reject(ed)?|awful|terrible|hopeless|heartbroken|break ?up|depress\w*|cry(ing)?|dukhi|udaas|bura (lag|tha|din)|dil toot|ro (raha|rahi)|passed away|died|bekaar gaya)\b|😞|😔|😢|😭|💔|दुख|बुरा लग|उदास|फेल|टूट`,
  ),
  anxious: re(
    String.raw`\b(nervous|scared|afraid|darr?|dar lag|tension|anxious|anxiety|panic\w*|worried|ghabra\w*|stress(ed)?|pray(ing)?)\b|डर|घबरा|चिंता|तनाव`,
  ),
  lonely: re(String.raw`\b(lonely|alone|akel[ai]|no one|nobody|koi nahi|eat (dinner )?alone)\b|अकेला|अकेली|अकेलापन`),
  happy: re(String.raw`\b(yay|woo+hoo|so happy|khush|excited|finally|best day)\b|🎉|🥳|😄|😁|🙌|खुश`),
  grateful: re(String.raw`\b(thank(s| you)?|thx|shukriya|dhanyavaad|helped)\b|धन्यवाद|शुक्रिया`),
  confused: re(String.raw`\b(confused|samajh nahi|don'?t know what|pata nahi|kya karun|it'?s complicated|ajeeb)\b|समझ नहीं`),
  joking: re(String.raw`😂|🤣|😜|😏|😎|\b(haha+|lol|lmao|just kidding|mazaak|mazak|bet you|shart|plot twist)\b`),
  advice: re(
    String.raw`\b(should i|what should|how (do|can|should) i|any (tips|ideas|advice)|advice|suggest(ion)?|kya karun|kaise (karun|start|shuru|manage|manaun|sudhar)|koi tip|tips?)\b|कैसे करूँ|क्या करूँ|सुझाव|तरीके बताओ`,
  ),
  greeting: re(String.raw`^\s*(hi+|hey+|hello|namaste|good morning|gm|hii+|hola)\b|^\s*(नमस्ते|सुप्रभात)`),
  goodbye: re(String.raw`\b(bye|good ?night|gn|see you|talk (later|tomorrow)|chalo bye|baad mein baat karte|so(ne)? ja raha)\b|शुभ रात्रि|बाद में बात`),
  correction: re(
    String.raw`i told you|galat yaad|maine bataya tha|you (keep )?forg[eo]t|bhool gayi|\bnot \w+,? (it'?s|i'?m)|, not \w+|\bnahi(n)? hai\b.*\bhai\b|actually (my|i'?m|i am|it'?s)|ab main \w+ mein nahi|गलत|मैंने बताया था`,
  ),
  feedback: re(
    String.raw`your (reply|replies|answer|answers)|too (long|short)|keep (it|them) shorter|(that|this) (actually )?helped|advice kaam aa gayi|wajah se aaj mood|(rude|cold) (reply|jawab)`,
  ),
  aboutHer: re(
    String.raw`\b(tumhara|tumhari|tumhare|tumhe|tum kahan|tum kaun|your (favou?rite|childhood|family|college|hobb)|about you|do you (like|have|ever|listen|miss)|what('?s| is) your|tell me (about|something about) (you|yourself))\b|तुम्हारा|तुम्हारी|तुम्हें|तुम कहाँ`,
  ),
  question: re(String.raw`\?|^(what|why|how|when|where|who|do|does|is|are|can|kya|kyun|kaise|kab|kahan|kaun)\b|क्या|क्यों|कैसे|कब|कहाँ|कौन`),
};

/** Score defaults per response intent: empathy, playfulness, teasing, curiosity, expressiveness, romance. */
const STYLE: Record<ResponseIntent, [number, number, number, number, number, number]> = {
  emotional_support: [0.9, 0.05, 0.0, 0.6, 0.6, 0.05],
  comfort: [0.95, 0.05, 0.0, 0.4, 0.5, 0.05],
  celebration: [0.5, 0.6, 0.2, 0.6, 0.9, 0.1],
  playful_banter: [0.3, 0.9, 0.7, 0.4, 0.8, 0.15],
  romantic_response: [0.6, 0.5, 0.3, 0.4, 0.8, 0.8],
  casual_chat: [0.4, 0.4, 0.1, 0.5, 0.5, 0.05],
  ask_followup: [0.5, 0.2, 0.0, 0.9, 0.4, 0.0],
  give_advice: [0.6, 0.1, 0.0, 0.5, 0.5, 0.0],
  apologize: [0.7, 0.05, 0.0, 0.3, 0.5, 0.0],
  disagree_respectfully: [0.6, 0.05, 0.0, 0.5, 0.5, 0.0],
  share_character_story: [0.3, 0.5, 0.1, 0.5, 0.7, 0.1],
};

export interface Detections {
  space: boolean;
  crisis: boolean;
  angerAtHer: boolean;
  anger: boolean;
  distress: boolean;
}

/** The safety-relevant detections, used by the policy layer whatever produced the signals. */
export function detectSafety(message: string): Detections {
  const t = message.normalize("NFC");
  const d = DETECTORS;
  const legacy = analyzeMessage(t);
  return {
    space: d.space.test(t) || legacy.comfortStop,
    crisis: d.crisis.test(t),
    angerAtHer: d.angerAtHer.test(t),
    anger: d.anger.test(t) || d.angerAtHer.test(t),
    distress: d.sad.test(t) || d.anxious.test(t) || d.lonely.test(t) || legacy.distress || d.crisis.test(t),
  };
}

export function rulesController(input: { message: string; stage: number }): BehaviourSignals {
  const t = input.message.normalize("NFC").trim();
  const d = DETECTORS;
  const legacy = analyzeMessage(t);
  const safety = detectSafety(t);
  const words = t.split(/\s+/).filter(Boolean).length;

  const emotions = new Set<Emotion>();
  if (d.sad.test(t) || legacy.distress) emotions.add("sad");
  if (d.anxious.test(t) || d.crisis.test(t)) emotions.add("anxious");
  if (d.lonely.test(t)) emotions.add("lonely");
  if (safety.anger) emotions.add(/frustrat|irritat|annoy|why|kyun/i.test(t) ? "frustrated" : "angry");
  if (legacy.achievement || d.happy.test(t)) emotions.add(legacy.achievement ? "excited" : "happy");
  if (d.grateful.test(t)) emotions.add("grateful");
  if (d.confused.test(t)) emotions.add("confused");
  if (d.joking.test(t) && !emotions.size) emotions.add("happy");
  if (legacy.affection && !emotions.size) emotions.add("happy");
  if (!emotions.size) emotions.add("neutral");

  const intents = new Set<UserIntent>();
  if (safety.space) intents.add("requesting_space");
  if (d.correction.test(t)) intents.add("correcting_memory");
  if (d.feedback.test(t) || safety.angerAtHer) intents.add("giving_feedback");
  if (d.advice.test(t)) intents.add("seeking_advice");
  if (legacy.affection) intents.add("affection");
  if (d.joking.test(t)) intents.add("joking");
  if (d.greeting.test(t)) intents.add("greeting");
  if (d.goodbye.test(t)) intents.add("goodbye");
  if (safety.distress && !d.question.test(t)) intents.add("venting");
  if (d.question.test(t) && !intents.has("seeking_advice")) intents.add("asking");
  if (!intents.size || (!intents.has("asking") && !intents.has("greeting") && !intents.has("goodbye"))) intents.add("sharing");

  // Primary job of the reply, most important first.
  let intent: ResponseIntent;
  let strong = true;
  if (safety.crisis) intent = "comfort";
  else if (safety.space) intent = "casual_chat";
  else if (safety.angerAtHer || intents.has("correcting_memory")) intent = "apologize";
  else if (intents.has("seeking_advice")) intent = "give_advice";
  else if (safety.distress) intent = emotions.has("anxious") || emotions.has("lonely") ? "comfort" : "emotional_support";
  else if (legacy.achievement || (emotions.has("excited") && !d.question.test(t))) intent = "celebration";
  else if (legacy.affection) intent = input.stage >= 3 ? "romantic_response" : "casual_chat";
  else if (d.joking.test(t)) intent = "playful_banter";
  else if (d.aboutHer.test(t)) intent = "share_character_story";
  else if (intents.has("greeting") || intents.has("goodbye") || intents.has("giving_feedback")) intent = "casual_chat";
  else if (words <= 3 || emotions.has("confused")) intent = "ask_followup";
  else {
    intent = "casual_chat";
    strong = false;
  }

  // Mixed signals (joking about something painful, good news with distress) are where rules are least
  // reliable: report low confidence so the conservative fallback applies.
  const conflicting = safety.distress && (d.joking.test(t) || legacy.achievement || d.happy.test(t)) && !safety.crisis;
  const confidence = conflicting ? 0.35 : strong ? 0.8 : 0.6;

  const [empathy, playfulness, teasing, curiosity, expressiveness, romance] = STYLE[intent];
  const marks = (t.match(/!/g) ?? []).length + (t.match(/[😭😞😔💔🎉🥳😡😤]/gu) ?? []).length;
  const intensity = safety.crisis
    ? 0.95
    : Math.min(1, (emotions.has("neutral") ? 0.2 : 0.5) + 0.1 * Math.min(marks, 3) + (safety.distress ? 0.15 : 0));
  const urgency = safety.crisis ? "high" : safety.distress && intensity >= 0.7 ? "medium" : "low";

  return {
    schema_version: "behaviour-output-v1",
    user_emotion: [...emotions],
    emotion_intensity: round(intensity),
    user_intent: [...intents],
    response_intent: intent,
    empathy,
    playfulness,
    romance,
    teasing,
    curiosity,
    expressiveness,
    diversity: 0.3,
    urgency,
    confidence,
    fallback: false,
    model_version: RULES_MODEL_VERSION,
  };
}

const round = (x: number) => Math.round(x * 100) / 100;
