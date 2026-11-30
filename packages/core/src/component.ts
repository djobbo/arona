import type { Component, View } from "@effect/ui";

/** Any Effect UI component, with each type parameter defaulted. */
export type AnyComponent<
  Name extends string = string,
  Props = any,
  Model = any,
  Msg = any,
  Events = any,
  R = any,
  V extends View.Elements = View.Elements,
> = Component.Members<Name, Props, Model, Msg, Events, R, V, any>;
