import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";
import { specSchema, type Spec } from "../model/spec";

const BASE = "/api/obslog/v1/boards";

export const boardSchema = z.object({
  id: z.string(),
  kind: z.enum(["board", "template"]),
  title: z.string(),
  description: z.string(),
  volcano: z.string(),
  shared: z.boolean(),
  spec: specSchema,
  version: z.number(),
  can_edit: z.boolean(),
  created_at: z.string(),
  created_by: z.string(),
  updated_at: z.string(),
  updated_by: z.string(),
});
export type Board = z.infer<typeof boardSchema>;
export type BoardInput = Pick<Board, "kind" | "title" | "description" | "volcano" | "shared"> & { spec: Spec; version?: number };

const KEY = ["correlate", "boards"] as const;
const path = (id: string) => `${BASE}/${encodeURIComponent(id)}`;

export function useBoards(volcano: string) {
  return useQuery({
    queryKey: [...KEY, "list", volcano],
    queryFn: async () => (await apiFetch(`${BASE}?${new URLSearchParams({ volcano })}`, z.object({ boards: z.array(boardSchema) }))).boards,
    enabled: !!volcano,
  });
}

/** Read once: a board being edited is not replaced under the person. */
export function useBoard(id: string | undefined) {
  return useQuery({ queryKey: [...KEY, "one", id], queryFn: () => apiFetch(path(id!), boardSchema), enabled: !!id, staleTime: Infinity, gcTime: 0, refetchOnWindowFocus: false });
}

export function useSaveBoard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string | null; input: BoardInput }) => apiFetch(id ? path(id) : BASE, boardSchema, { method: id ? "PUT" : "POST", body: JSON.stringify(input) }),
    onSuccess: (b) => {
      if (b.kind === "board") qc.setQueryData([...KEY, "one", b.id], b);
      return qc.invalidateQueries({ queryKey: [...KEY, "list"] });
    },
  });
}

export function useDeleteBoard() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (id: string) => apiFetch(path(id), z.unknown(), { method: "DELETE" }), onSuccess: () => qc.invalidateQueries({ queryKey: [...KEY, "list"] }) });
}
