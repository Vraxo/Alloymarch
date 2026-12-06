# Audio assets

These UI sounds are original procedural assets generated for Alloymarch and
released under CC0. They are intentionally short and mono so they layer cleanly
over combat and menu ambience.

The set follows a battlefield-control palette: low chassis thumps, metallic
latch transients and brief radio squelches rather than clean musical beeps.

| File | Use | Character |
| --- | --- | --- |
| `ui-click.wav` | primary button / toggle press | rifle-bolt crack and low control thud |
| `ui-confirm.wav` | launch, deploy, confirm | radio acknowledgement, twin locking clamps and servo settle |
| `ui-back.wav` | back and cancel | pneumatic pressure release and latch knock |
| `ui-error.wav` | rejected or unavailable action | three-pulse low klaxon with radio static |

Pointer-over is silent; the visual hover state is the feedback.

## Menu theme

The home screen looks for:

```
public/audio/menu-theme.mp3
```

That is served at `audio/menu-theme.mp3` and loops quietly behind the attract
footage. If the file is absent the menu stays silent; dropping the track in is
the only change required.
