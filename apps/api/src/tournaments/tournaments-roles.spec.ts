// The decorators store their roles through Reflect; without this the
// metadata reads as undefined and every expectation below would pass for the
// wrong reason. main.ts pulls it in for the application, not for a unit test.
import 'reflect-metadata';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { TournamentsController } from './tournaments.controller';
import { JudgementsController } from '../judgements/judgements.controller';

/**
 * Who may run a match, and who may only judge it.
 *
 * The two jobs are different, and until 30.11.2026 the application could not
 * tell them apart: the API had a JUDGE role that was allowed to rule on
 * answers, and the one screen where ruling happens was closed to anybody who
 * was not an ADMIN. One person therefore read the questions aloud, held the
 * clock and made every call — the arrangement most likely to go wrong on the
 * evening it matters.
 *
 * Opening that screen to a judge is a frontend change, and a frontend change
 * is not a permission. This file is the permission: it states, endpoint by
 * endpoint, which roles the server accepts, so that the half of the screen a
 * judge must not have cannot be handed over by editing a component. Adding a
 * role here is a deliberate act with a diff; forgetting to is caught.
 *
 * What this file does NOT prove, learned the hard way on 01.12.2026: a
 * decorator is the label on the door, not the lock. The service behind
 * getLiveState held a second, hand-written copy of the same rule and refused
 * a judge with "Not found" while every expectation here passed. The lock is
 * covered by live-state.int-spec.ts, which calls the service as each role.
 * Read the two together; neither is sufficient alone.
 *
 * The rule behind the table: a judge may SEE the match and RULE on answers.
 * Everything that moves the match forward — starting it, launching the next
 * question, extending the reading, finishing it, deleting it — belongs to the
 * host alone, because two people with a launch button is a worse problem than
 * one person with too much to do.
 */

const HOST_ONLY = ['ADMIN', 'SUPERADMIN'];
const HOST_AND_JUDGE = ['ADMIN', 'SUPERADMIN', 'JUDGE'];

function rolesOf(controller: any, method: string): string[] | undefined {
  const handler = controller.prototype[method];
  expect(typeof handler).toBe('function');
  return Reflect.getMetadata(ROLES_KEY, handler);
}

describe('who may do what during a live match', () => {
  describe('the host alone moves the match', () => {
    const controls = [
      'start',
      'finish',
      'remove',
      'launchQuestion',
      'extendReading',
      'getCurrentQuestion',
      'create',
      'update',
      'approve',
      'reject',
      'adminSummary',
      'fillTestQuestions',
    ];

    it.each(controls)('%s stays with ADMIN and SUPERADMIN', (method) => {
      expect(rolesOf(TournamentsController, method)).toEqual(HOST_ONLY);
    });

    it('nothing a judge can reach starts or ends a tournament', () => {
      for (const method of controls) {
        expect(rolesOf(TournamentsController, method)).not.toContain('JUDGE');
      }
    });
  });

  describe('the judge sees the match and rules on answers', () => {
    it('may read the live state, which is where the answers are', () => {
      expect(rolesOf(TournamentsController, 'getLiveState')).toEqual(HOST_AND_JUDGE);
    });

    it('may rule, undo a ruling and read the rulings made', () => {
      // Class-level @Roles on the judgements controller: the metadata hangs
      // on the class, not the handlers.
      expect(Reflect.getMetadata(ROLES_KEY, JudgementsController)).toEqual(HOST_AND_JUDGE);
    });
  });

  it('the split is exactly these two sets and nothing in between', () => {
    // A third shape — a lone 'JUDGE', or an endpoint opened to 'USER' — would
    // be a decision nobody made on purpose.
    const everyRuleInTheController = Object.getOwnPropertyNames(TournamentsController.prototype)
      .filter((name) => name !== 'constructor')
      .map((name) => rolesOf(TournamentsController, name))
      .filter((roles): roles is string[] => Array.isArray(roles));

    expect(everyRuleInTheController.length).toBeGreaterThan(0);
    for (const roles of everyRuleInTheController) {
      expect([HOST_ONLY, HOST_AND_JUDGE]).toContainEqual(roles);
    }
  });
});
