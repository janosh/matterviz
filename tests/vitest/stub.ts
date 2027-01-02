// Fields of T at any depth, each of its declared type. Methods may return stubs, too.
type Stub<T> = T extends (...args: infer Args) => infer Result
  ? (...args: Args) => Result | Stub<Result>
  : { [Key in keyof T]?: T[Key] | Stub<T[Key]> }

// Stand-in for a T of which the code under test reads only these fields. Unlike a cast from
// `unknown`, a field of another type is an error, and so is one T lacks in an object literal.
export const stub = <T>(fields: NoInfer<Stub<T>>): T => fields as T
