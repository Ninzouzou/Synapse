import { kv } from '@vercel/kv';

async function safeKvGet(key) {
  try {
    return await kv.get(key);
  } catch (err) {
    console.warn('KV indisponible (lecture):', err.message);
    return null;
  }
}

async function safeKvSet(key, value, options) {
  try {
    await kv.set(key, value, options);
  } catch (err) {
    console.warn('KV indisponible (écriture):', err.message);
  }
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Méthode non autorisée' });
  }

  const today = new Date().toISOString().split('T')[0];
  const cacheKey = `synapse_daily_${today}`;
  const historyKey = 'synapse_history';

  try {
    // 1. Retour instantané si déjà en cache pour aujourd'hui
    const cached = await safeKvGet(cacheKey);
    if (cached && cached.themes) {
      return res.status(200).json(cached);
    }

    // 2. Historique anti-répétition (30 derniers jours)
    const history = (await safeKvGet(historyKey)) || { motus: [], debats: [] };
    const bannedMotus = (history.motus || []).slice(-30).join(', ') || 'Aucun';
    const bannedDebats = (history.debats || []).slice(-30).join(' | ') || 'Aucun';

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return res.status(500).json({ error: 'GEMINI_API_KEY manquante dans Vercel.' });
    }

    // 3. Super Prompt complet
    const prompt = `Tu es un concepteur pédagogique exigeant pour l'application d'entraînement cérébral "Synapse" (niveau adulte cultivé, intermédiaire à difficile).
Génère le pack du jour pour la date ${today}.

RÈGLES STRICTES :
- Renvoie UNIQUEMENT un objet JSON valide, sans texte ni balises Markdown autour.
- Langue : français irréprochable.
- Ne réutilise AUCUN de ces anciens mots Motus : [${bannedMotus}].
- Ne réutilise AUCUN de ces anciens débats : [${bannedDebats}].
- Pour "motus" : un mot français courant ou soutenu, entre 5 et 12 lettres, en MAJUSCULES, SANS ACCENTS, sans tiret ni espace.
- Pour "debat" : une question ouverte engageante (éthique, société, philosophie ou quotidien), varie complètement les tournures (interdit de commencer par "Faut-il mieux").
- Pour "themes" : génère exactement 3 questions par thème pour les 9 thèmes suivants : "Économie", "Science", "Culture", "Géographie", "Histoire", "Mythologie", "Sport", "Langue", "Train".
  - Chaque question doit appeler une réponse courte (1 à 3 mots ou une année) tapable au clavier.
  - "a" doit être un tableau de 1 à 3 variantes acceptées en minuscules (ex: ["louis xiv", "louis 14"]).
  - Pour "Géographie", "exp" doit obligatoirement préciser le continent et la localisation géographique exacte.
  - Pour "Train", pose des questions sur le ferroviaire (lignes mythiques, records, histoire des trains, réseaux mondiaux, métros).
- Pour "plume" : 3 phrases issues de la littérature mondiale (traduites en français) contenant chacune exactement 1 faute d'orthographe ou de grammaire subtile, avec le mot erroné, le mot corrigé et la règle précise.
- Pour "memoire" : 5 paires date/fait historique variées et précises.

STRUCTURE JSON EXACTE ATTENDUE :
{
  "date": "${today}",
  "motus": "EXEMPLE",
  "debat": {
    "theme": "Nom du thème",
    "question": "Question ouverte inédite ?"
  },
  "themes": {
    "Économie": [{ "q": "Question ?", "a": ["réponse 1", "variante"], "exp": "Explication concise en 1 phrase." }],
    "Science": [],
    "Culture": [],
    "Géographie": [],
    "Histoire": [],
    "Mythologie": [],
    "Sport": [],
    "Langue": [],
    "Train": []
  },
  "plume": [
    {
      "auteur": "Nom de l'auteur",
      "oeuvre": "Titre de l'œuvre",
      "phrase": "Phrase contenant exactement une faute subtile.",
      "mot_faux": "faute",
      "mot_correct": "correction",
      "regle": "Explication claire de la règle."
    }
  ],
  "memoire": [
    { "date": "1515", "fait": "Bataille de Marignan" }
  ]
}`;

    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.9
          }
        })
      }
    );

    if (!geminiRes.ok) {
      const errText = await geminiRes.text();
      return res.status(502).json({ error: 'Erreur API Gemini', details: errText });
    }

    const geminiJson = await geminiRes.json();
    const rawText = geminiJson.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const cleaned = rawText.replace(/^```json\s*|\s*```$/g, '').trim();
    const dailyData = JSON.parse(cleaned);

    if (!dailyData || !dailyData.themes) {
      return res.status(502).json({ error: 'Réponse JSON Gemini incomplète' });
    }

    // 4. Sauvegarde 24h + historique anti-répétition
    await safeKvSet(cacheKey, dailyData, { ex: 86400 });

    const updatedHistory = {
      motus: [...(history.motus || []), dailyData.motus].filter(Boolean).slice(-30),
      debats: [...(history.debats || []), dailyData.debat?.question].filter(Boolean).slice(-30)
    };
    await safeKvSet(historyKey, updatedHistory);

    return res.status(200).json(dailyData);
  } catch (error) {
    return res.status(500).json({ error: 'Erreur serveur', message: error.message });
  }
}
