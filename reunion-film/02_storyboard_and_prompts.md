# 02 — Storyboard and Shot Prompts

Format: 16:9, 24 fps, target 40–55 s final.
Style: photorealistic emotional drama, soft golden-hour light, natural skin texture, no glow outlines.

## Step 0 — Make clean reference stills first (do this before any video)

Video models hold identity far better when given a clean, same-lighting keyframe than when given a raw snapshot with background and text.

| Still | Made from | Task |
|---|---|---|
| `K-FATHER-black` | ref01 | Remove background and caption; crop head-and-shoulders on neutral ground. |
| `K-FATHER-white` | K-FATHER-black | **Image edit only**: change the black dishdasha to a pure white Iraqi dishdasha, same cut and collar. Do not touch face, hair or beard. |
| `K-GIRL`, `K-BOYA`, `K-BOYB`, `K-BOYC` | ref02–05 | Remove background people/objects; keep face and outfit unchanged. |
| `K-GARDEN-wide`, `K-GARDEN-path` | text-to-image | The garden environment (prompt below), no people. |
| `K-FAMILY` (optional) | Stills above | One composite still of father + children standing in the garden. Check faces before any video. |

**Keyframe prompt — father in white dishdasha (image edit):**
> Edit this photo only by replacing the black dishdasha with a pure white traditional Iraqi dishdasha with a closed front and small band collar, natural cotton folds. Keep the face, eyes, eyebrows, nose, mouth, hairstyle and the full black-and-grey beard completely unchanged. Do not smooth skin or change age. Neutral soft background.

**Garden environment prompt (no people):**
> Photorealistic peaceful garden at golden hour: a bright pale stone pathway winding between white flowering shrubs and elegant green trees, a calm clear stream alongside, soft luminous white-gold light, gentle low clouds, subtle volumetric rays, distant pale classical architecture in soft haze. Natural depth of field, realistic materials, cinematic colour. Not cartoon, not fantasy game art, no figures, no religious imagery.

## Shots

Attach the listed keyframes as reference images in every generation. Where a service supports only one start image, use the composite or the closest keyframe as the start frame.

### SHOT 01 — The Heavenly Pathway (6 s)
- Refs: `K-GARDEN-wide`/`K-GARDEN-path`. Optionally a tiny distant figure — leave the father out here; his identity is established in Shot 02.
- Prompt: *Slow gentle dolly forward along a luminous stone pathway through a peaceful garden of white flowers and green trees, a stream flowing beside it, soft golden-white sunlight with subtle volumetric rays, light mist, far-off pale architecture. Cinematic, photorealistic, natural depth of field, slow steady camera.*

### SHOT 02 — The Father Appears (7 s)
- Refs: `K-FATHER-white`, `K-GARDEN-path`
- Prompt: *Medium-full shot. A middle-aged man with a full black-and-grey beard and short dark hair, wearing a pure white traditional Iraqi dishdasha, walks slowly and naturally toward the camera along a bright garden pathway. Warm, peaceful, welcoming expression with a faint smile. Natural walking gait, cloth moving realistically. Soft golden-hour light, shallow depth of field. Camera slowly backs away at walking pace.*
- Keep camera movement minimal; walking toward camera is the riskiest move for identity, so generate 3+ takes.

### SHOT 03 — The Family Appears (7 s)
- Refs: all four children keyframes, `K-GARDEN-wide`
- Prompt: *Medium-wide shot. Four children (a small girl in a white floral prayer garment and three boys of different ages) stand together in a peaceful white-flowered garden at golden hour. They look up and notice someone off-screen, expressions soft and hopeful, subtle and not exaggerated. They begin to walk gently forward. Natural movement, realistic clothing, no running.* (Describe each child in a few words matching 01_identity_sheets.md.)

### SHOT 04 — The Father Opens His Arms (6 s)
- Refs: `K-FATHER-white`
- Prompt: *Medium shot, then slow push in. The man in the white Iraqi dishdasha stops, looks toward someone off-screen, his expression turns to a warm loving smile, and he slowly raises both arms and opens them wide. Natural arm and shoulder movement, sleeves of the dishdasha moving realistically, correct hands with five fingers. Soft golden light.*

### SHOT 05 — The Children Approach (6 s)
- Refs: `K-FATHER-white` + children keyframes
- Prompt: *Medium-wide shot from slightly behind the man's shoulder. Children walk quickly but naturally toward him across the garden path. He bends slightly to welcome them. No running blur, no sliding, no floating. Consistent faces and clothing.*
- If the model fails with 4 children, split into two shots (the two older boys / the girl and youngest boy) and join in the edit.

### SHOT 06 — The Family Embrace (9 s)
- Refs: `K-FAMILY` composite if available.
- Prompt: *The man in the white Iraqi dishdasha kneels slightly and gently embraces the children, arms around their shoulders, children's arms around him. Quiet, tender, natural contact. Slow cinematic orbit/dolly. Ends on a slow pull-back to a wide shot of the family together on the garden path in golden light.*
- This is the hardest shot. Try: (a) start-frame = composite, (b) shorter 5 s embrace plus a separate 4 s pull-back wide, (c) split into two embraces (two children each) joined by a cross-dissolve.

## Negative prompt (use where the service has one)
> cartoon, fantasy, video game, glowing outline, halo, extra people, duplicated faces, face morph, changed beard, younger face, smooth plastic skin, extra fingers, distorted hands, merged bodies, floating, sliding feet, text, watermark, logo, religious figure, angels, wings

## Total length
Shots 6 + 7 + 7 + 6 + 6 + 9 = **41 s**, plus 1 s crossfades overlapping (≈ −5 s) ⇒ ≈ **36 s**. To hit 40–55 s, extend Shot 06 to 12 s, add a 4 s closing wide, and lengthen Shot 01 to 8 s; the assemble script handles any lengths.
