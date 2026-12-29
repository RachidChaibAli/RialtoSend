import secrets

ADJECTIVES = [
    "Red", "Blue", "Green", "Golden", "Silver", "Bright", "Cosmic", "Silent",
    "Swift", "Brave", "Calm", "Clever", "Gentle", "Happy", "Lucky", "Sunny",
    "Wild", "Amber", "Crystal", "Ruby", "Shadow", "Velvet", "Frosty", "Neon"
]

NOUNS = [
    "Strawberry", "Mango", "Falcon", "Panda", "Fox", "Otter", "Wolf", "Tiger",
    "Eagle", "Dolphin", "Koala", "Hawk", "Badger", "Owl", "Lynx", "Bear",
    "Cheetah", "Robin", "Sparrow", "Comet", "Pixel", "Wave", "Forest", "Star"
]


def generate_display_name() -> str:
    """`Adjective Noun#NNNNNN` from a CSPRNG, so aliases cannot be predicted."""
    adj = secrets.choice(ADJECTIVES)
    noun = secrets.choice(NOUNS)
    tag = secrets.randbelow(10**6)
    return f"{adj} {noun}#{tag:06d}"

