import { SetMetadata } from '@nestjs/common';

export const REVEALS_ANSWERS_KEY = 'reveals_answers';

/**
 * Marks a route that is allowed to return a correct answer to someone who is
 * neither an administrator nor a judge.
 *
 * AnswerDisclosureInterceptor strips answers from every other response, so
 * this decorator is the only way such data leaves the API — and a route that
 * carries it must decide for itself WHEN, using mayRevealCorrectAnswer().
 * The decorator grants permission to decide; it is not permission to reveal.
 *
 * Every use is listed in route-inventory.spec.ts. Adding one without updating
 * that list fails the build, which is the point: opening this door should cost
 * a deliberate line in a test that someone reads.
 */
export const RevealsAnswers = () => SetMetadata(REVEALS_ANSWERS_KEY, true);
