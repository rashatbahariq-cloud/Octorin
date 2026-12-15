# ADR-0001 — المكدس التقني
**القرار:** Backend = Node 22 + TypeScript + Fastify + `pg` (SQL صريح، بلا ORM) · Web = React + Vite (RTL) · Mobile = Flutter · DB = PostgreSQL 16.
**الأسباب:** (1) SQL صريح يجعل RLS والقيود والـ triggers ظاهرة وقابلة للمراجعة؛ ORM يخفي منطق العزل. (2) TypeScript واحد للـ API والويب. (3) Fastify أداء جيد + مخططات تحقق. (4) Flutter مطلوب من المواصفة.
**البدائل المرفوضة:** Django/ORM (إخفاء SQL)، Supabase مباشرة (يربطنا بمزود ويصعّب فصل أدوار المطور).
