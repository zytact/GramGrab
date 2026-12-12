import { FastCheck as fc } from 'effect';

const refusesToString = fc.string().map(message => ({
  toString: () => {
    throw new Error(message);
  },
}));

export const thrownValue: fc.Arbitrary<unknown> = fc.oneof(
  fc.anything({
    withBigInt: true,
    withBoxedValues: true,
    withDate: true,
    withMap: true,
    withNullPrototype: true,
    withSet: true,
    withTypedArray: true,
  }),
  fc.string().map(message => new Error(message)),
  refusesToString
);
