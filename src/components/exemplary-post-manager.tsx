"use client";

import { useEffect, useState } from "react";
import type { ExemplaryPost } from "@/lib/types";
import { groupReferencePosts, getReferenceSource, normalizeReferenceSource } from "@/lib/reference-post-groups";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { AlertIcon, PlusIcon, TrashIcon } from "@/components/ui/icons";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";

type ExemplaryPostManagerProps = {
  selectedAccountId: string | null;
};

export function ExemplaryPostManager({ selectedAccountId }: ExemplaryPostManagerProps) {
  return selectedAccountId ? <AccountReferencePosts key={selectedAccountId} selectedAccountId={selectedAccountId} /> : null;
}

function AccountReferencePosts({ selectedAccountId }: { selectedAccountId: string }) {
  const toast = useToast();
  const confirm = useConfirm();

  const [posts, setPosts] = useState<ExemplaryPost[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [text, setText] = useState("");
  const [platform, setPlatform] = useState<"x" | "threads">("x");
  const [handle, setHandle] = useState("");
  const [url, setUrl] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const resetForm = () => { setText(""); setExplanation(""); setHandle(""); setUrl(""); setEditingId(null); };
  const [explanation, setExplanation] = useState("");
  const [isAdding, setIsAdding] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    setPosts([]); setText(""); setExplanation(""); setHandle(""); setUrl(""); setEditingId(null);
    if (!selectedAccountId) return;
    let cancelled = false;

    const fetchPosts = async () => {
      setIsLoading(true);
      setError(null);
      try {
        const res = await fetch(
          `/api/accounts/${selectedAccountId}/exemplary-posts`,
        );
        const data = await res.json();
        if (cancelled) return;
        if (data.ok) setPosts(data.posts);
        else setError(data.message ?? "お手本投稿を読み込めませんでした。");
      } catch {
        if (!cancelled) setError("お手本投稿を読み込めませんでした。");
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    fetchPosts();
    return () => {
      cancelled = true;
    };
  }, [selectedAccountId]);

  const handleAdd = async () => {
    if (!selectedAccountId || !text.trim() || !explanation.trim()) return;
    setIsAdding(true);
    try {
      const source = normalizeReferenceSource({ platform, handle, url });
      const res = await fetch(
        `/api/accounts/${selectedAccountId}/exemplary-posts${editingId ? `/${editingId}` : ""}`,
        {
          method: editingId ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, explanation, source }),
        },
      );
      const data = await res.json();
      if (!data.ok) throw new Error(data.message ?? "登録に失敗しました。");
      setPosts((prev) => editingId ? prev.map(p => p.id === editingId ? data.post : p) : [data.post, ...prev]);
      resetForm();
      toast.success(editingId ? "参考投稿を更新しました。" : "参考投稿を追加しました。");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setIsAdding(false);
    }
  };

  const handleDelete = async (post: ExemplaryPost) => {
    if (!selectedAccountId) return;
    const ok = await confirm({
      title: "このお手本投稿を削除しますか？",
      description: "削除すると元に戻せません。",
      confirmLabel: "削除する",
      destructive: true,
    });
    if (!ok) return;

    setDeletingId(post.id);
    try {
      const res = await fetch(
        `/api/accounts/${selectedAccountId}/exemplary-posts/${post.id}`,
        { method: "DELETE" },
      );
      if (!res.ok) throw new Error();
      setPosts((prev) => prev.filter((item) => item.id !== post.id));
      toast.success("お手本投稿を削除しました。");
    } catch {
      toast.error("削除に失敗しました。");
    } finally {
      setDeletingId(null);
    }
  };

  if (!selectedAccountId) return null;

  const canSubmit = Boolean(text.trim() && explanation.trim() && handle.trim());
  const groups = groupReferencePosts(posts);
  const editPost = (post: ExemplaryPost) => {
    const source = getReferenceSource(post);
    setEditingId(post.id); setText(post.text); setExplanation(post.explanation);
    setPlatform(source?.platform ?? "x"); setHandle(source?.handle ?? ""); setUrl(source?.url ?? "");
  };

  return (
    <Card className="flex flex-col">
      <CardHeader>
        <CardTitle>参考投稿・取得元アカウント別</CardTitle>
        <CardDescription>
          この運用アカウント専用の参考投稿を、取得元のSNSアカウントごとにまとめます。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex-1 space-y-4">
        <div className="space-y-3 rounded-lg border border-border bg-muted/40 p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label="取得元SNS">{id => <Select id={id} value={platform} onChange={e => setPlatform(e.target.value as "x" | "threads")}><option value="x">X</option><option value="threads">Threads</option></Select>}</Field>
            <Field label="取得元アカウント">{id => <Input id={id} value={handle} onChange={e => setHandle(e.target.value)} placeholder="@handle" />}</Field>
          </div>
          <Field label="原典URL（任意）">{id => <Input id={id} value={url} onChange={e => setUrl(e.target.value)} placeholder="https://..." />}</Field>
          <Field label="投稿本文">
            {(id) => (
              <Textarea
                id={id}
                rows={3}
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder="お手本にしたい投稿の本文を貼り付けます"
              />
            )}
          </Field>
          <Field
            label="良いと感じた理由"
            hint="なぜ良いのかを書くほど、生成の精度が上がります。"
          >
            {(id) => (
              <Textarea
                id={id}
                rows={2}
                value={explanation}
                onChange={(event) => setExplanation(event.target.value)}
                placeholder="例: 冒頭の一文で結論を提示していて続きが読みたくなる"
              />
            )}
          </Field>
          <div className="flex justify-end gap-2">
            {editingId && <Button size="sm" variant="ghost" onClick={resetForm}>キャンセル</Button>}
            <Button
              size="sm"
              loading={isAdding}
              disabled={!canSubmit}
              onClick={handleAdd}
            >
              {isAdding ? null : <PlusIcon className="h-3.5 w-3.5" />}
              {editingId ? "更新する" : "追加する"}
            </Button>
          </div>
        </div>

        {isLoading ? (
          <div className="space-y-2">
            {Array.from({ length: 2 }).map((_, index) => (
              <Skeleton key={index} className="h-20 w-full" />
            ))}
          </div>
        ) : error ? (
          <EmptyState
            tone="error"
            icon={<AlertIcon className="h-5 w-5" />}
            title="読み込みに失敗しました"
            description={error}
          />
        ) : posts.length === 0 ? (
          <EmptyState
            title="お手本投稿はまだありません"
            description="上のフォームから、参考にしたい投稿を登録してください。"
          />
        ) : (
          <div className="space-y-4">
            {groups.map(group => <section key={group.key} className="space-y-2 rounded-lg border border-border p-3">
              <div className="flex items-center justify-between gap-2"><h4 className="font-medium">{group.source ? `${group.source.platform === "x" ? "X" : "Threads"} / @${group.source.handle}` : "取得元未設定"} ({group.posts.length})</h4>
              {group.source && <Button size="sm" variant="ghost" onClick={() => { resetForm(); setPlatform(group.source!.platform); setHandle(group.source!.handle); }}>この取得元に追加</Button>}</div>
              <ul className="space-y-2">
            {group.posts.map((post) => (
              <li
                key={post.id}
                className="rounded-lg border border-border bg-background p-3"
              >
                <p className="whitespace-pre-wrap text-sm">{post.text}</p>
                {getReferenceSource(post)?.url && <a className="text-xs underline" href={getReferenceSource(post)?.url} target="_blank" rel="noreferrer">原典</a>}
                <p className="mt-1.5 text-xs text-muted-foreground">
                  理由: {post.explanation}
                </p>
                <div className="mt-2 flex justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => editPost(post)}>編集・取得元変更</Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={deletingId === post.id}
                    onClick={() => handleDelete(post)}
                    className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                  >
                    {deletingId === post.id ? null : (
                      <TrashIcon className="h-3.5 w-3.5" />
                    )}
                    削除
                  </Button>
                </div>
              </li>
            ))}
              </ul>
            </section>)}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
