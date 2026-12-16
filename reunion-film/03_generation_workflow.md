# 03 — Generation Workflow (free-tier first)

## What I could and could not verify
I did **not** check live pricing, credit limits or terms for Kling, Luma, Pika, Hailuo, Wan or any other service, and I used none of them. Free tiers change often; check the plan page and the generation screen, which shows the credit cost before you commit.

In this session there are already-connected tools that can generate video/images (for example Higgsfield, ElevenLabs creative tools, vidIQ video generation). They are **credit-based**. I have not called them and will not until you approve a specific service and a credit budget.

## Check each service for these before choosing
1. Free generations per day/month and whether they carry a watermark.
2. Does image-to-video accept **multiple reference images** or a single start frame? (Multi-reference/“elements/ingredients/character” features give the best identity hold.)
3. Max clip length and max resolution on the free plan. 1080p is rarely free; if a free plan only gives 720p, I will upscale in the edit (see 04) and tell you.
4. Is commercial/public use allowed? Are you allowed to upload photos of other people (consent)? You are posting family photos — only use services whose terms you accept.

## Suggested order
1. **Stills** — do Step 0 of `02_storyboard_and_prompts.md` with an image editor (any service with image edit). Verify the white dishdasha still looks like the same man before any video is made.
2. **Test one shot first** (Shot 02). If the face is right on a free tier, use it for all shots. If not, try a different service for that shot only; mixing services is fine as the edit unifies colour.
3. Generate **3 takes per shot**; pick the best by `05_qc_checklist.md`.
4. Save the winners as `clips/shot01.mp4` … `shot06.mp4` with the take number in a sidecar note.
5. Run `edit/assemble.sh`.

## Rules of thumb that protect identity
- Medium shots, slow camera, 5–8 s clips. Avoid fast turns, big head rotation, occlusion by other people.
- Generate the father and the children **separately**, then join; the group embrace is where identity breaks.
- If a free tier forces one start image, make a composite still with all faces clearly visible and front-lit.
- If a shot fails twice, simplify the shot, not the identity requirement.

## What I can do next, without any service
- Prepare and crop the reference stills locally (cropping, removing the caption and the background person in ref02).
- Run the assembly/edit once you have clips.
- Draft the 3 candidate recordings' licence-check notes for the audio.

## What I need from you to continue
- Names/relationships and the tone answer in `README.md`.
- Which service(s) to use and a credit budget, **or** you run the prompts yourself and drop clips into `clips/`.
- The licensed recitation file (see `04_edit_and_sound.md`).
