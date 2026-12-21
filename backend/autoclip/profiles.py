"""Per-job editorial guidance. Profiles never replace hard duration limits."""

from typing import Literal

HighlightProfile = Literal["standard", "gaming", "podcast", "educational"]

GUIDANCE: dict[HighlightProfile, str] = {
    "standard": "",
    "gaming": (
        "Find a clear challenge, failure or surprise and the immediate spoken reaction. "
        "Include the setup. Do not infer unseen gameplay from noise or pauses.\n"
    ),
    "podcast": (
        "Prefer standalone exchanges. Include the actual answer or reveal, not just the "
        "question or the buildup. If necessary start later with a self-contained answer.\n"
    ),
    "educational": (
        "Choose one idea with a concrete example and a clear takeaway. Avoid explanations "
        "that depend on a missing diagram or an earlier definition.\n"
    ),
}

# Soft targets for scoring only, subordinate to campaign preferences.
IDEAL_SECONDS = {"gaming": (8, 30), "podcast": (20, 60), "educational": (15, 45)}
