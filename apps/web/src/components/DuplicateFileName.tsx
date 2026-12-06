import { AlertTriangle } from "lucide-react";
import { comparisonName, nameDifference } from "../lib/name-difference";
import type { VideoFile } from "../types";

// Text with the parts that differ from [other] marked (Duplicados: a renamed copy at a glance).
export function DiffText({ text, other }: { text: string; other: string }) {
  return (
    <>
      {nameDifference(text, other).map((part, index) =>
        part.differs ? <mark className="vc-name-diff" key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>
      )}
    </>
  );
}

function folderOf(relativePath: string): string {
  const index = Math.max(relativePath.lastIndexOf("/"), relativePath.lastIndexOf("\\"));
  return index > 0 ? relativePath.slice(0, index) : "";
}

// A copy's full name and folder, never cut, each compared with the rest of its group, and a mark
// when its drive is at risk.
export function DuplicateFileName({ file, group, nameClassName, pathClassName }: {
  file: VideoFile;
  group: VideoFile[];
  nameClassName?: string;
  pathClassName?: string;
}) {
  const folder = folderOf(file.relativePath);
  const otherFolder = comparisonName(folder, group.filter((item) => item.id !== file.id).map((item) => folderOf(item.relativePath)));
  return (
    <>
      <strong className={nameClassName}>
        <DiffText text={file.filename} other={comparisonName(file.filename, group.map((item) => item.filename))} />
      </strong>
      <span className={pathClassName}>
        {file.disk?.name ?? "-"}
        {folder ? <>{" · "}<DiffText text={folder} other={otherFolder} /></> : null}
      </span>
      {file.disk?.atRisk ? (
        <span className="vc-dup-risk"><AlertTriangle size={12} aria-hidden="true" />Disco en riesgo</span>
      ) : null}
    </>
  );
}
