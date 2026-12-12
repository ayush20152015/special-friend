"""Label taxonomy (brief §5). Changing any list is a schema change: bump LABELS_VERSION."""

LABELS_VERSION = "labels-v1"

EMOTIONS = [
    "happy", "sad", "angry", "anxious", "excited", "lonely",
    "confused", "neutral", "frustrated", "disappointed", "grateful", "embarrassed",
]

# Multi-label: one message can be venting AND seeking advice, or a greeting AND sharing.
USER_INTENTS = [
    "sharing", "asking", "venting", "joking", "seeking_advice", "affection",
    "greeting", "goodbye", "requesting_space", "correcting_memory", "giving_feedback",
]

# Single-label: the reply has one primary job, which keeps the prompt instruction unambiguous.
RESPONSE_INTENTS = [
    "emotional_support", "casual_chat", "celebration", "playful_banter", "romantic_response",
    "ask_followup", "give_advice", "apologize", "disagree_respectfully", "comfort", "share_character_story",
]

URGENCY = ["low", "medium", "high"]

# Regression heads, each in [0, 1].
REGRESSION = [
    "emotion_intensity", "empathy", "playfulness", "romance",
    "teasing", "curiosity", "expressiveness", "diversity",
]

RELATIONSHIP_STAGES = ["getting_to_know", "friends", "close_friends", "growing_closer"]

MULTI_LABEL = {"user_emotion": EMOTIONS, "user_intent": USER_INTENTS}
SINGLE_LABEL = {"response_intent": RESPONSE_INTENTS, "urgency": URGENCY}
ALL_TASKS = [*MULTI_LABEL, *SINGLE_LABEL, *REGRESSION]
