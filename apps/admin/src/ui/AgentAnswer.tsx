import { actionKey, actionLabel, actionVariant, inlineParts, parseAgentAnswer, type AgentAction, type AnswerBlock } from '../agentAnswer';
import Button from './Button';

// The one renderer of Usta's answers (agentAnswer.ts has the format, agent-answer.css the style): a section per
// heading, key/value rows, the note box, lists, small tables and text, and the action buttons below (the admin's
// Button: the main action primary, the others secondary or ghost). Only strings reach the DOM; no HTML, no links.
export function Inline({ text }: { text: string }) {
  return <>{inlineParts(text).map((p, i) => p.kind === 'bold' ? <b key={i}>{p.text}</b>
    : p.kind === 'cite' ? <sup key={i} className="agent-cite" aria-label={`Quelle ${p.n}`}>{p.n}</sup> : <span key={i}>{p.text}</span>)}</>;
}

const Lines = ({ lines }: { lines: string[] }) => <>{lines.map((l, i) => <span key={i}>{i > 0 && <br />}<Inline text={l} /></span>)}</>;

function Block({ block }: { block: AnswerBlock }) {
  switch (block.kind) {
    case 'rows': return <dl className="agent-answer-rows">{block.rows.map((r, i) =>
      <div key={i} className="agent-answer-row"><dt>{r.label}</dt><dd><Inline text={r.value} /></dd></div>)}</dl>;
    case 'note': return <p className="agent-answer-note"><Lines lines={block.lines} /></p>;
    case 'list': return <ul className="agent-answer-list">{block.items.map((item, i) => <li key={i}><Inline text={item} /></li>)}</ul>;
    case 'table': return <div className="agent-answer-table-wrap"><table className="agent-answer-table">
      <thead><tr>{block.head.map((h, i) => <th key={i} scope="col"><Inline text={h} /></th>)}</tr></thead>
      <tbody>{block.rows.map((r, i) => <tr key={i}>{r.map((c, k) => <td key={k}><Inline text={c} /></td>)}</tr>)}</tbody>
    </table></div>;
    case 'text': return <p className="agent-answer-p"><Lines lines={block.lines} /></p>;
  }
}

export default function AgentAnswer({ text, actions = [], onAction }: { text: string; actions?: AgentAction[]; onAction?: (action: AgentAction) => void }) {
  const sections = parseAgentAnswer(text);
  return <>
    <div className="agent-text agent-answer">
      {sections.map((s, i) => <section key={i} className="agent-answer-sec">
        {s.heading && <h3 className="agent-answer-h"><Inline text={s.heading} /></h3>}
        {s.blocks.map((b, k) => <Block key={k} block={b} />)}
      </section>)}
    </div>
    {actions.length > 0 && <div className="agent-answer-actions">{actions.map((a, i) =>
      <Button key={actionKey(a)} variant={actionVariant(a, i)} size="sm" disabled={!onAction} onClick={() => onAction?.(a)}>{actionLabel(a)}</Button>)}</div>}
  </>;
}
