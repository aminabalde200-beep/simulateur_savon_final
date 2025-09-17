// Declaration des Constantes globales 
// Couleurs des savons : neutre au départ, rose si bon, rouge si défectueux
const COLOR_NEUTRAL = 0xaaaaaa;
const COLOR_GOOD    = 0xff69b4;  
const COLOR_BAD     = 0xff0000;

// === Variables globales ===
let app;                   // l'application Pixi
let conveyorContainer;     // conteneur principal

// Différents "calques" (tapis, savons, machines)
let conveyorLayer, soapLayer, stationLayer;
let belt;                  // tapis roulant
let stations = [];         // liste des stations (mélange, moulage...)

// État du système
let soaps = [];            // tous les savons en cours
let running = false;       // est-ce que ça tourne ?
let paused = false;        // est-ce que c’est en pause ?
let soapInterval = null;   // timer de création des savons
let productionSpeed = 10;  // vitesse (sec par savon)
let defectRate = 30;       // % de défaut
let finishedCount = 0;     // compteur de produits finis
let rejectedCount = 0;     // compteur de rejetés

// Animation du tapis (on garde une référence pour pause/reprendre)
let conveyorTween = null;

//  Fonction principale 
async function initApp() {

  // On attend que la page soit chargée
  await new Promise(resolve => {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", resolve);
    } else {
      resolve();
    }
  });

  // Initialisation de PixiJS
  app = new PIXI.Application({
    width: 1030,
    height: 600,
    backgroundColor: 0x000000
  });
  document.getElementById("simulation-container").appendChild(app.view);

  // Chargement des images nécessaires
  const textures = await PIXI.Assets.load([
    "assets/conveyor-sides.png",
    "assets/conveyor-long.png",
    "assets/cover-hopper.png",
    "assets/cover.png",
    "assets/cover-top.png",
    "assets/scanner-high.png",
    "assets/cover-stripe.png"
  ]);

  // Construction de la scène (tapis, machines, etc.)
  loadSprites(textures);
}

//  Construction du tapis et des stations 
function loadSprites(textures) {
  const conveyorTexture = textures["assets/conveyor-long.png"];
  const hopperTexture   = textures["assets/cover-hopper.png"];
  const moldTexture     = textures["assets/cover.png"];
  const dryTexture      = textures["assets/cover-top.png"];
  const scannerTexture  = textures["assets/scanner-high.png"];
  const robotTexture    = textures["assets/cover-stripe.png"];

  conveyorContainer = new PIXI.Container();
  app.stage.addChild(conveyorContainer);

  // On crée 3 couches : tapis, savons, machines
  conveyorLayer = new PIXI.Container();
  soapLayer     = new PIXI.Container();
  stationLayer  = new PIXI.Container();

  conveyorContainer.addChild(conveyorLayer);
  conveyorContainer.addChild(soapLayer);
  conveyorContainer.addChild(stationLayer);

  //  Tapis roulant (fait de plusieurs segments qui bougent) 
  const OVERLAP_PX = 8;
  const STEP = conveyorTexture.width - OVERLAP_PX;
  const SEG_COUNT = Math.ceil((app.renderer.width + 600) / STEP) + 3;

  belt = new PIXI.Container();
  belt.x = 100;
  belt.y = 320;
  conveyorLayer.addChild(belt);

  for (let i = 0; i < SEG_COUNT; i++) {
    const seg = new PIXI.Sprite(conveyorTexture);
    seg.anchor.set(0, 0.5);
    seg.x = i * STEP;
    seg.y = 0;
    belt.addChild(seg);
  }

  // Fonction qui anime le tapis (boucle infinie)
  function animateConveyor() {
    if (conveyorTween) conveyorTween.kill(); // éviter les doublons
    conveyorTween = gsap.to(belt, {
      x: `+=${STEP}`,
      duration: 1,
      ease: "linear",
      repeat: -1,
      modifiers: {
        x: (val) => {
          const base = 100;
          const nx = parseFloat(val);
          const offset = ((nx - base) % STEP + STEP) % STEP;
          return base + offset; // boucle sans saut
        }
      }
    });
  }
  window.animateConveyor = animateConveyor; // pour y accéder plus tard

  //  Bacs de rejet et de finis 
  const rejectBin = new PIXI.Graphics();
  rejectBin.beginFill(0xff0000);
  rejectBin.drawRect(0, 0, 150, 50);
  rejectBin.endFill();
  rejectBin.x = 550;
  rejectBin.y = 430;
  conveyorLayer.addChild(rejectBin);

  const rejectLabel = new PIXI.Text("Bac de rejet", { fontSize: 14, fill: 0xffffff });
  rejectLabel.x = rejectBin.x + 20;
  rejectLabel.y = rejectBin.y + 15;
  conveyorLayer.addChild(rejectLabel);

  const finishedBin = new PIXI.Graphics();
  finishedBin.beginFill(0x228b22);
  finishedBin.drawRect(0, 0, 150, 50);
  finishedBin.endFill();
  finishedBin.x = app.renderer.width - 200;
  finishedBin.y = 430;
  conveyorLayer.addChild(finishedBin);

  const finishedLabel = new PIXI.Text("Produits finis", { fontSize: 14, fill: 0xffffff });
  finishedLabel.x = finishedBin.x + 10;
  finishedLabel.y = finishedBin.y + 15;
  conveyorLayer.addChild(finishedLabel);

  // Les differentes Stations de production 
  const stationData = [
    { name: "Mélange",  texture: hopperTexture },
    { name: "Moulage",  texture: moldTexture },
    { name: "Séchage",  texture: dryTexture },
    { name: "Qualité",  texture: scannerTexture },
    { name: "Emballage",texture: robotTexture }
  ];

  stations = [];
  stationData.forEach((station, index) => {
    const sprite = new PIXI.Sprite(station.texture);
    sprite.x = 200 + index * 150;
    sprite.y = belt.y - 65;
    sprite.scale.set(2);
    sprite.rotation = -Math.PI / 10; // petit angle pour mieux voir

    stationLayer.addChild(sprite);

    const label = new PIXI.Text(station.name, { fontSize: 14, fill: 0xffffff, fontWeight: "bold" });
    label.x = sprite.x;
    label.y = sprite.y - 5;
    stationLayer.addChild(label);

    stations.push({ sprite, name: station.name });
  });

  //  Création d'un savon (forme de base) 
  function createSoapGraphic(color = COLOR_NEUTRAL, rounded = true) {
    const g = new PIXI.Graphics();
    g.beginFill(color);
    if (rounded) g.drawRoundedRect(-20, -10, 40, 20, 10);
    else g.drawRect(-20, -10, 40, 20);
    g.endFill();
    g.colorValue = color;
    g.rounded = rounded;
    return g;
  }

  // Fonction pour changer la couleur progressivement (interpolation)
  function tweenSoapColor(soap, newColor, duration = 0.5) {
    const startColor = soap.colorValue || COLOR_NEUTRAL;
    const colorObj = { t: 0 };
    gsap.to(colorObj, {
      t: 1,
      duration,
      onUpdate: () => {
        const r = ((startColor >> 16) & 0xff) * (1 - colorObj.t) + ((newColor >> 16) & 0xff) * colorObj.t;
        const g = ((startColor >>  8) & 0xff) * (1 - colorObj.t) + ((newColor >>  8) & 0xff) * colorObj.t;
        const b = ( startColor        & 0xff) * (1 - colorObj.t) + ( newColor        & 0xff) * colorObj.t;
        const interpolatedColor = ((r & 0xff) << 16) | ((g & 0xff) << 8) | (b & 0xff);

        soap.clear();
        soap.beginFill(interpolatedColor);
        if (soap.rounded) soap.drawRoundedRect(-20, -10, 40, 20, 10);
        else soap.drawRect(-20, -10, 40, 20);
        soap.endFill();
        soap.colorValue = interpolatedColor;
      }
    });
  }

  //  Animations des différentes étapes des phases de production 

  // La phase du melange 
  function animateMixing(soap, onComplete) {
    gsap.to(soap, {
      rotation: -0.5,
      duration: 0.2,
      yoyo: true,
      repeat: 3,
      ease: "sine.inOut",
      onComplete: () => { soap.rotation = 0; onComplete(); }
    });
  }


  // La phase du moulage
  function animateMolding(soap, onComplete) {
    gsap.to(soap.scale, {
      y: 0.6,
      duration: 0.2,
      yoyo: true,
      repeat: 1,
      ease: "sine.inOut",
      onComplete: () => {

        // Après moulage → savon rose rectangulaire
        soap.clear();
        soap.beginFill(COLOR_GOOD);  
        soap.drawRect(-20, -10, 40, 20);
        soap.endFill();
        soap.colorValue = COLOR_GOOD;
        soap.rounded = false;
        onComplete();
      }
    });
  }


  // La phase du sechage
  function animateDrying(soap, onComplete) {
    const originalColor = soap.colorValue || COLOR_GOOD;
    const dryingColor = 0xffe066;

    // effet chaleur
    tweenSoapColor(soap, dryingColor, 0.3);

    // vapeur (petits cercles blancs qui montent)
    for (let i = 0; i < 8; i++) {
      const vapor = new PIXI.Graphics();
      const size = 4 + Math.random() * 4;
      vapor.beginFill(0xffffff, 0.5);
      vapor.drawCircle(0, 0, size);
      vapor.endFill();

      vapor.x = soap.x + (Math.random() - 0.5) * 20;
      vapor.y = soap.y - 15;
      soapLayer.addChild(vapor);

      gsap.to(vapor, {
        y: vapor.y - 30 - Math.random() * 10,
        alpha: 0,
        duration: 1 + Math.random(),
        ease: "sine.out",
        onComplete: () => { soapLayer.removeChild(vapor); }
      });
    }

    // tremblement pour simuler la chaleur
    gsap.to(soap, {
      y: soap.y - 5,
      duration: 0.1,
      repeat: 8,
      yoyo: true,
      ease: "sine.inOut",
      onComplete: () => { tweenSoapColor(soap, originalColor, 0.3); onComplete(); }
    });
  }


  // La phase du controle de qualite
  function animateQuality(soap, station, onComplete) {

    // Inspection visuelle (sprite qui clignote)
    gsap.to(station.sprite, {
      alpha: 0.3,
      duration: 0.2,
      yoyo: true,
      repeat: 3,
      onComplete: () => { station.sprite.alpha = 1; onComplete(); }
    });
  }


  // La phase de l'emballage
  function animatePackaging(soap, onComplete) {

    // Création du film plastique
    const wrapper = new PIXI.Graphics();
    wrapper.beginFill(0x87ceeb, 0.4);
    wrapper.drawRoundedRect(-25, -15, 50, 30, 6);
    wrapper.endFill();
    wrapper.x = soap.x;
    wrapper.y = soap.y;
    soapLayer.addChild(wrapper);

    wrapper.scale.set(0, 0);
    gsap.to(wrapper.scale, { x: 1, y: 1, duration: 0.4, ease: "back.out(1.7)" });

    // wrapper (pour l'emballage du savon) suit le savon
    const track = () => {
      if (wrapper.parent && soap.parent) {
        wrapper.x = soap.x; wrapper.y = soap.y;
      } else {
        gsap.ticker.remove(track);
      }
    };
    gsap.ticker.add(track);

    // savon emballé → bac des produits finis
    gsap.delayedCall(0.6, () => {
      gsap.to([soap, wrapper], {
        x: app.renderer.width - 130,
        y: 430,
        duration: 1,
        ease: "power1.inOut",
        onComplete: () => {
          soapLayer.removeChild(soap);
          soapLayer.removeChild(wrapper);
          finishedCount++;
          updateCounters();
          onComplete();
        }
      });
    });
  }

  // Mise à jour des compteurs 
  function updateCounters() {
    document.getElementById("finishedCount").textContent = finishedCount;
    document.getElementById("rejectedCount").textContent = rejectedCount;
  }
  window.updateCounters = updateCounters;

  //  Fonction qui crée un savon et le fait avancer 
  function createSoap() {
    const soap = createSoapGraphic(COLOR_NEUTRAL, true);
    soap.x = 80;
    soap.y = belt.y;
    soap.stageIndex = 0;
    soapLayer.addChild(soap);
    soaps.push(soap);

    // fonction pour faire avancer le savon étape par étape
    function moveSoap(soap) {
      gsap.to(soap, {
        x: app.renderer.width - 100,
        duration: productionSpeed,
        ease: "linear",
        onUpdate: () => {
          if (soap.stageIndex < stations.length) {
            const station = stations[soap.stageIndex];
            if (soap.x >= station.sprite.x) {
              gsap.killTweensOf(soap);

              switch (station.name) {

                case "Mélange":
                  animateMixing(soap, () => { soap.stageIndex++; moveSoap(soap); });
                  break;

                case "Moulage":
                  animateMolding(soap, () => { soap.stageIndex++; moveSoap(soap); });
                  break;

                case "Séchage":
                  animateDrying(soap, () => { soap.stageIndex++; moveSoap(soap); });
                  break;

                case "Qualité":
                  animateQuality(soap, station, () => {
                    const isDefective = Math.random() * 100 < defectRate;
                    if (isDefective) {
                      // savon défectueux → bac de rejet
                      gsap.to(soap, {
                        alpha: 0.2, duration: 0.15, yoyo: true, repeat: 3, ease: "power1.inOut",
                        onComplete: () => {
                          tweenSoapColor(soap, COLOR_BAD, 0.3);
                          gsap.to(soap, {
                            x: rejectBin.x + 50 + Math.random() * 20,
                            y: rejectBin.y + 10 + Math.random() * 20,
                            rotation: "+=1",
                            duration: 0.8,
                            ease: "back.in(1.7)",
                            onComplete: () => {
                              soapLayer.removeChild(soap);
                              rejectedCount++;
                              updateCounters();
                            }
                          });
                        }
                      });
                    } else {
                      soap.stageIndex++; moveSoap(soap);
                    }
                  });
                  break;

                case "Emballage":
                  animatePackaging(soap, () => { soap.stageIndex++; moveSoap(soap); });
                  break;
              }
            }
          }
        }
      });
    }

    moveSoap(soap);
  }
  window.createSoap = createSoap;

  // Sliders vitesse et % défaut (mise à jour des valeurs) 
  document.getElementById("speedRange").addEventListener("input", (e) => {
    productionSpeed = parseInt(e.target.value, 10);
    document.getElementById("speedValue").textContent = productionSpeed;
  });
  document.getElementById("defectRange").addEventListener("input", (e) => {
    defectRate = parseInt(e.target.value, 10);
    document.getElementById("defectValue").textContent = defectRate;
  });
}

// Boutons Start, Stop, Resume, Reset 
document.getElementById("startBtn").addEventListener("click", () => {
  if (!running) {
    running = true;
    paused = false;

    // lancer tapis
    if (conveyorTween) conveyorTween.resume();
    else if (typeof animateConveyor === "function") animateConveyor();

    // produire des savons régulièrement
    const interval = (productionSpeed * 1000) / 3;
    soapInterval = setInterval(() => { if (typeof createSoap === "function") createSoap(); }, interval);

    document.getElementById("resumeBtn").disabled = true;
    document.getElementById("startBtn").disabled = true;
  }
});

document.getElementById("stopBtn").addEventListener("click", () => {
  if (running) {
    running = false;
    paused = true;

    clearInterval(soapInterval);
    soapInterval = null;

    if (conveyorTween) conveyorTween.pause();
    gsap.globalTimeline.pause();

    document.getElementById("resumeBtn").disabled = false;
    document.getElementById("startBtn").disabled = false;
  }
});

document.getElementById("resumeBtn").addEventListener("click", () => {
  if (paused) {
    running = true;
    paused = false;

    const interval = (productionSpeed * 1000) / 3;
    soapInterval = setInterval(() => { if (typeof createSoap === "function") createSoap(); }, interval);

    if (conveyorTween) conveyorTween.resume();
    gsap.globalTimeline.resume();

    document.getElementById("resumeBtn").disabled = true;
    document.getElementById("startBtn").disabled = true;
  }
});

document.getElementById("resetBtn").addEventListener("click", () => {
  running = false;
  paused  = false;

  clearInterval(soapInterval);
  soapInterval = null;

  if (conveyorTween) { conveyorTween.kill(); conveyorTween = null; }
  gsap.globalTimeline.clear(true);

  if (soapLayer) soapLayer.removeChildren();
  soaps = [];

  if (belt) belt.x = 100;

  finishedCount = 0;
  rejectedCount = 0;
  if (typeof updateCounters === "function") updateCounters();

  document.getElementById("resumeBtn").disabled = true;
  document.getElementById("startBtn").disabled  = false;
});

// Démarrage 
initApp();
