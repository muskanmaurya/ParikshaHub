import { createRoot } from 'react-dom/client'
import './style.css'

function Landing() {
  return <main>
    <header><strong>PH</strong> Saptagiri State Recruitment Board</header>
    <section>
      <small>PUBLIC RECRUITMENT &nbsp; / &nbsp; DEMO</small>
      <h1>Pariksha<span>Hub</span></h1>
      <p>A fictional government examination management platform for Saptagiri State.</p>
    </section>
    <footer>Development preview · Candidate services are not yet available.</footer>
  </main>
}

createRoot(document.getElementById('root')!).render(<Landing />)
