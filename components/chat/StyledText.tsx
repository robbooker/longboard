import { Fragment, type ReactNode } from "react";
import { chatStyledParts } from "@/lib/chatTextStyle";

export default function StyledText({ text, children }: { text: string; children?: (value: string) => ReactNode }) {
  return chatStyledParts(text).map((part, index) => {
    let node = children ? children(part.text) : part.text;
    if (part.strike) node = <s>{node}</s>;
    if (part.italic) node = <em>{node}</em>;
    if (part.bold) node = <strong>{node}</strong>;
    return <Fragment key={index}>{node}</Fragment>;
  });
}
