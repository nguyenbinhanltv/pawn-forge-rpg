import { CAMPAIGN_SECONDS, MARKET } from './config';
import type { Settlement } from './engine/Simulation';
import type { EndingId } from './types';

export const ENDINGS: Record<EndingId, { title: string; when: string }> = {
  'merchant-win': {
    title: 'Merchant Win',
    when: `Reach the closing bell at ${CAMPAIGN_SECONDS} s with a net margin of at least ${MARKET.winMargin * 100}% and bad debt at or under ${MARKET.winBadDebt}%.`,
  },
  'market-collapse': {
    title: 'Market Collapse',
    when: `One sect is wiped out, War-Balance stays beyond ±${MARKET.collapseFrom} until the collapse clock fills, the stall goes insolvent, or the margin ends under ${MARKET.winMargin * 100}%.`,
  },
  'debt-mutiny': {
    title: 'Debt Mutiny',
    when: `Bad debt stays above ${MARKET.mutinyFrom}% until the mutiny clock fills, or closes the campaign above ${MARKET.winBadDebt}%.`,
  },
};

const money = (n: number): string => Math.round(n).toLocaleString('en-US');
const pct = (n: number): string => `${Math.round(n)}%`;
const clock = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const balance = (b: number): string => (Math.abs(b) < 1 ? 'level' : `${Math.round(Math.abs(b))} to the ${b > 0 ? 'Righteous' : 'Demon'} Sect`);

const table = (rows: [string, string][]): string => ['| Item | Amount |', '| --- | ---: |', ...rows.map(([a, b]) => `| ${a} | ${b} |`)].join('\n');

function campaign(s: Settlement): string {
  const { income, expense } = s.books;
  return `## Campaign ${s.campaign}: ${ENDINGS[s.ending].title}${s.ending === 'merchant-win' ? ` (grade ${s.grade})` : ''}

${s.reason}

Seed ${s.seed}, closed at ${clock(s.seconds)} of ${clock(CAMPAIGN_SECONDS)}.

| Victory measure | Result |
| --- | ---: |
| Net profit margin | ${pct(s.margin * 100)} |
| Debt recovered | ${pct(s.recovery * 100)} |
| Bad debt at close | ${pct(s.badDebtPct)} |
| Collateral seized | ${money(s.books.seized)} |
| Collateral still held | ${money(s.collateralHeld)} |
| Time in the trading band (±${MARKET.band}) | ${pct(s.inBandPct)} |
| War-Balance at close | ${balance(s.balance)} |

### Profit and loss

${table([
  ['Upfront sales', money(income.sales)],
  ['Lease payments', money(income.rent)],
  ['Collateral contracts', money(income.collateral)],
  ['Repo fees', money(income.fees)],
  ['Redeemed wrecks', money(income.salvage)],
  ['**Total income**', `**${money(s.income)}**`],
  ['Forge materials', money(-expense.materials)],
  ['Stall upkeep', money(-expense.upkeep)],
  ['Refunds on broken contracts', money(-expense.refunds)],
  ['Lost to raids', money(-expense.raids)],
  ['Audit fines', money(-expense.fines)],
  ['**Net profit**', `**${money(s.profit)}**`],
  ['Closing funds', money(s.funds)],
])}

### Conduct

- ${s.books.contracts} contracts written, ${s.books.repos} goods recalled, ${s.books.breaches} of them from customers in good standing.
- ${money(s.books.lent)} lent out, ${money(s.books.recovered)} of troubled debt recovered, ${money(s.books.writtenOff)} written off.
- ${money(s.books.subsidy)} given away in subsidies. ${s.books.faultySold} faulty items sold, ${s.books.backlashes} blew up, ${s.books.audits} audits.
- Standing: Orthodox ${Math.round(s.reputation.orthodox)}, Demonic ${Math.round(s.reputation.demonic)}, audit heat ${Math.round(s.reputation.audit)}.
- Losses: ${s.losses[0]} Righteous, ${s.losses[1]} Demon. ${s.scrap} scrap brought in by the runner.
`;
}

/** Markdown for docs/ledger-report.md, covering every campaign settled this session. */
export function renderLedgerReport(history: readonly Settlement[]): string {
  const rows = (Object.keys(ENDINGS) as EndingId[]).map((id) => {
    const hits = history.filter((s) => s.ending === id).map((s) => s.campaign);
    return `| ${ENDINGS[id].title} | ${ENDINGS[id].when} | ${hits.length ? `Campaign ${hits.join(', ')}` : 'Not this session'} |`;
  });
  return `# Pawn Forge: ledger report

Exported from the settlement screen. ${history.length} ${history.length === 1 ? 'campaign' : 'campaigns'} settled this session.

| Ending | How it happens | Reached |
| --- | --- | --- |
${rows.join('\n')}

${history.map(campaign).join('\n')}`;
}

export type ExportResult = 'saved' | 'downloaded';

/** Writes docs/ledger-report.md through the Vite server, or downloads it on a static host. */
export async function exportLedgerReport(history: readonly Settlement[]): Promise<ExportResult> {
  const text = renderLedgerReport(history);
  // Only the local Vite server can save files. Anywhere else, asking would just log a failed request.
  if (['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) && (await save(text))) return 'saved';
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'ledger-report.md';
  link.click();
  // Safari still needs the URL for a moment after the click.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return 'downloaded';
}

async function save(text: string): Promise<boolean> {
  try {
    const response = await fetch(`${import.meta.env.BASE_URL}__ledger-report`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/markdown', 'X-Pawn-Forge': 'ledger' },
      body: text,
    });
    return response.ok && response.headers.get('X-Pawn-Forge') === 'saved';
  } catch {
    return false;
  }
}
