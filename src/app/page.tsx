import { CreatePrompt } from "@/components/home/CreatePrompt";

export default function Home() {
  return (
    <main className="grid min-h-0 flex-1 place-items-center overflow-y-auto px-6 sm:px-[8%]">
      <h1 className="sr-only">创建应用</h1>
      <CreatePrompt />
    </main>
  );
}
