export type ActRoute = 'now' | 'card' | 'request';

export type ActWay = 'system' | 'step' | 'conversation' | 'editor';

export interface ActCall {
  readonly way: ActWay;
  readonly decision: 'alone' | 'approval';
  readonly reversible?: boolean;
  readonly personOnly?: boolean;
  readonly ownRequest?: boolean;
  readonly onItself?: boolean;
  readonly cards?: boolean;
  readonly cardEveryAct?: boolean;
}

export function actRoute(call: ActCall): ActRoute {
  const alone = call.decision === 'alone';
  const undoable = call.reversible === true;
  switch (call.way) {
    case 'editor': {
      return 'now';
    }
    case 'system': {
      return alone ? 'now' : 'request';
    }
    case 'step': {
      return call.ownRequest === true || (alone && !undoable && call.onItself !== true)
        ? 'now'
        : 'request';
    }
    case 'conversation': {
      if (call.personOnly === true) return 'card';
      if (call.cards === false) return 'now';
      return alone && undoable && call.cardEveryAct !== true ? 'now' : 'card';
    }
  }
}
