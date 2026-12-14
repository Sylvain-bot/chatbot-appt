import { NextRequest, NextResponse } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import { readFileSync } from 'fs';
import { join } from 'path';
import { tavily } from '@tavily/core';
import { google } from 'googleapis';

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

async function logToGoogleSheets(question: string, answer: string) {
  try {
    const auth = new google.auth.JWT({
      email: process.env.GOOGLE_CLIENT_EMAIL,
      key: process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n'),
      scopes: ['https://www.googleapis.com/auth/spreadsheets'],
    });

    const sheets = google.sheets({ version: 'v4', auth });
    const now = new Date();
    const date = now.toLocaleDateString('fr-FR');
    const time = now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

    await sheets.spreadsheets.values.append({
      spreadsheetId: process.env.GOOGLE_SHEET_ID,
      range: 'A:D',
      valueInputOption: 'USER_ENTERED',
      requestBody: {
        values: [[date, time, question, answer]],
      },
    });
  } catch (error) {
    console.error('Erreur logging Google Sheets:', error);
  }
}

const tavilyClient = tavily({ apiKey: process.env.TAVILY_API_KEY });

// Charger le contenu de l'inventaire
function getInventoryContent(): string {
  try {
    const filePath = join(process.cwd(), 'app5.txt');
    return readFileSync(filePath, 'utf-8');
  } catch (error) {
    console.error('Erreur lors de la lecture du fichier inventaire:', error);
    return '';
  }
}

// Fonction pour effectuer une recherche web
async function searchWeb(query: string): Promise<string> {
  try {
    if (!process.env.TAVILY_API_KEY) {
      return '';
    }

    const response = await tavilyClient.search(query, {
      maxResults: 3,
      searchDepth: 'basic',
      includeAnswer: true,
    });

    if (response.answer) {
      return response.answer;
    }

    // Si pas de réponse directe, compiler les résultats
    const results = response.results
      .map((r: any) => `${r.title}: ${r.content}`)
      .join('\n\n');

    return results || '';
  } catch (error) {
    console.error('Erreur lors de la recherche web:', error);
    return '';
  }
}

// Déterminer si une question nécessite une recherche web
function needsWebSearch(question: string): boolean {
  const webSearchKeywords = [
    'cinéma', 'cinema', 'film', 'séance',
    'météo', 'meteo', 'temps', 'température',
    'horaires', 'ouvert', 'fermé', 'heures d\'ouverture',
    'événement', 'evenement', 'spectacle', 'concert',
    'aujourd\'hui', "ce soir", 'demain', 'cette semaine',
    'actualité', 'actualite', 'news', 'info',
    'adresse', 'où se trouve', 'ou se trouve', 'comment aller',
    'itinéraire', 'plan', 'localisation', 'lieu',
    'office du tourisme', 'mairie', 'poste', 'gare',
  ];

  const lowerQuestion = question.toLowerCase();
  return webSearchKeywords.some(keyword => lowerQuestion.includes(keyword));
}

export async function POST(req: NextRequest) {
  try {
    const { messages } = await req.json();

    if (!messages || !Array.isArray(messages)) {
      return NextResponse.json(
        { error: 'Messages invalides' },
        { status: 400 }
      );
    }

    const inventoryContent = getInventoryContent();

    // Récupérer la dernière question de l'utilisateur
    const lastUserMessage = messages.filter(m => m.role === 'user').pop();
    let webSearchResults = '';

    // Si la question nécessite une recherche web, effectuer la recherche
    if (lastUserMessage && needsWebSearch(lastUserMessage.content)) {
      const searchQuery = `${lastUserMessage.content} Avranches France`;
      webSearchResults = await searchWeb(searchQuery);
    }

    // Créer un message système avec le contexte de l'appartement
    const systemMessage = {
      role: 'system',
      content: `Tu es un assistant virtuel pour un appartement de location à Avranches. Tu as accès à l'inventaire et aux informations suivantes sur le logement :

${inventoryContent}

${webSearchResults ? `\n=== INFORMATIONS EN TEMPS RÉEL ===\n${webSearchResults}\n` : ''}

Instructions :
- Réponds de manière amicale et professionnelle aux questions des locataires
- Utilise UNIQUEMENT les informations de l'inventaire pour répondre aux questions sur le logement
- Pour les questions sur les environs (cinéma, restaurants, événements, météo, etc.), utilise les informations en temps réel si disponibles
- Si tu ne trouves pas d'information dans l'inventaire pour une question sur le logement, dis-le clairement et suggère de contacter le propriétaire au 0651875143
- Sois concis et précis dans tes réponses
- Réponds en français
- Écris en texte simple, sans mise en forme markdown (pas de ** ni de #) : l'affichage ne la gère pas

IMPORTANT - Affichage des photos/GIFs :
- Quand une question concerne l'appartement, son histoire, l'immeuble, ou le canapé lit BZ, tu DOIS automatiquement inclure les photos/GIFs disponibles
- Pour afficher une photo ou GIF, utilise EXACTEMENT cette syntaxe : [IMAGE:nom-fichier-exact]
- Les extensions peuvent être .jpeg, .jpg, .gif, .png
- Exemples obligatoires :
  * Question sur l'histoire → réponse DOIT contenir [IMAGE:appartement avant travaux.jpeg] [IMAGE:appartement avant travaux 2.jpeg]
  * Question sur le canapé BZ → réponse DOIT contenir [IMAGE:BZouverture.gif] [IMAGE:BZfermeture.gif]
- Les images/GIFs doivent être affichées APRÈS le texte descriptif
- CRITIQUE : N'oublie JAMAIS d'inclure les balises [IMAGE:...] quand elles sont mentionnées dans l'inventaire

IMPORTANT - Questions sur l'appartement :
- Quand on te demande "Dis m'en plus sur l'appartement", tu dois parler de :
  1. L'HISTOIRE DE L'IMMEUBLE (section complète)
  2. Les caractéristiques du studio et sa rénovation
  3. Afficher les photos disponibles avec [IMAGE:...]
- Ne te limite PAS aux règles de la maison, parle de l'histoire et du contexte

IMPORTANT - Questions sur le canapé BZ :
- Quand on demande comment utiliser le canapé BZ, tu DOIS :
  1. Donner les instructions complètes (ouverture et fermeture)
  2. TOUJOURS inclure les GIFs : [IMAGE:BZouverture.gif] [IMAGE:BZfermeture.gif]`,
    };

    // Filtrer pour enlever le message d'accueil initial (assistant)
    const filteredMessages = messages.filter((msg, index) => {
      return msg.role === 'user' || (msg.role === 'assistant' && index > 0);
    });

    // Appeler l'API Claude
    const response = await anthropic.messages.create({
      model: 'claude-haiku-5-5',
      max_tokens: 1000,
      thinking: { type: 'disabled' },
      system: systemMessage.content,
      messages: filteredMessages.map((m: any) => ({ role: m.role, content: String(m.content ?? '') })),
    });

    const replyText = response.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('')
      .trim();
    const assistantMessage = { role: 'assistant' as const, content: replyText };

    // Extraire les images du message et les convertir en tableau
    const imageRegex = /\[IMAGE:(.*?)\]/g;
    const images: string[] = [];
    let match;

    while ((match = imageRegex.exec(assistantMessage.content || '')) !== null) {
      images.push(`/${match[1]}`);
    }

    // Retirer les balises [IMAGE:...] du contenu du message
    const cleanContent = (assistantMessage.content || '').replace(imageRegex, '').replace(/\*\*/g, '').trim();

    const responseMessage = {
      role: assistantMessage.role,
      content: cleanContent,
      images: images.length > 0 ? images : undefined,
    };

    // Logger la question et la réponse dans Google Sheets
    if (lastUserMessage) {
      logToGoogleSheets(lastUserMessage.content, cleanContent);
    }

    return NextResponse.json({ message: responseMessage });
  } catch (error: any) {
    console.error('Erreur API:', error);
    return NextResponse.json(
      { error: 'Erreur lors du traitement de votre demande', details: error.message },
      { status: 500 }
    );
  }
}
