// 開発用の入口 (./s.sh p)。中身は src/lib/server/set-plan.ts
import { setPlan } from '../src/lib/server/set-plan.ts';

process.exit(setPlan(process.argv.slice(2)));
