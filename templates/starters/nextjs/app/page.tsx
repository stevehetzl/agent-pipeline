import site from '@/site.json';

export default function Home() {
    return (
        <main>
            <h1>{site.name}</h1>
            <p>{site.description}</p>
        </main>
    );
}
