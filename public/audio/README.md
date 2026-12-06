# Audio assets

These UI sounds are original procedural assets generated for Alloymarch and
released under CC0. They are intentionally short and mono so they layer cleanly
over combat and menu ambience.

| File | Use |
| --- | --- |
| `ui-hover.wav` | soft pointer-over tick |
| `ui-click.wav` | primary button / toggle press |
| `ui-confirm.wav` | launch, deploy, confirm |
| `ui-back.wav` | back and cancel |
| `ui-error.wav` | rejected or unavailable action |

## Menu theme

The home screen looks for:

```
public/audio/menu-theme.mp3
```

That is served at `audio/menu-theme.mp3` and loops quietly behind the attract
footage. If the file is absent the menu stays silent; dropping the track in is
the only change required.
