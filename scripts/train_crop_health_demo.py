"""Train a small rice/maize health classifier from the ICAR image archive.

The source archive stays where the user downloaded it. Extracted example images
and the trained classifier are written under backend/uploads/cv_health_demo,
which is local demo state and is not committed to the repository.
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import zipfile
from pathlib import Path

import joblib
import numpy as np
import torch
from PIL import Image
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, classification_report, confusion_matrix, f1_score, precision_score, recall_score
from sklearn.model_selection import train_test_split
from torchvision.models import ResNet50_Weights, resnet50


PROJECT_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_ARCHIVE = Path.home() / "Downloads" / "Rice_and_Maize_Dataset.zip"
OUTPUT_DIR = PROJECT_ROOT / "backend" / "uploads" / "cv_health_demo"
IMAGE_DIR = OUTPUT_DIR / "images"


def parse_label(member_name: str) -> tuple[str, str] | None:
    parts = member_name.replace("\\", "/").split("/")
    if len(parts) < 3 or parts[0] not in {"Rice", "Maize"}:
        return None
    if not parts[-1].lower().endswith((".jpg", ".jpeg", ".png")):
        return None
    if parts[1] == "Healthy":
        return parts[0], f"{parts[0]}/Healthy"
    if parts[1] == "Disease" and len(parts) >= 4:
        return parts[0], f"{parts[0]}/Disease/{parts[2]}"
    if parts[1] == "Insect-pests" and len(parts) >= 4:
        return parts[0], f"{parts[0]}/Insect-pests/{parts[2]}"
    return None


def pretty_condition(label: str) -> str:
    parts = label.split("/")
    if parts[-1] == "Healthy":
        return "Healthy"
    name = re.sub(r"^\d+_", "", parts[-1]).replace("_", " ").strip().title()
    return name


def crop_condition_probabilities(probabilities: np.ndarray, classes: np.ndarray, crops: np.ndarray):
    """Condition health output on the crop type known for each demo case."""
    conditional = np.zeros_like(probabilities)
    healthy_probability = np.zeros(len(crops), dtype=np.float32)
    for row, crop in enumerate(crops):
        crop_columns = np.asarray([label.startswith(f"{crop}/") for label in classes])
        crop_mass = float(probabilities[row, crop_columns].sum())
        if crop_mass > 1e-12:
            conditional[row, crop_columns] = probabilities[row, crop_columns] / crop_mass
        healthy_column = np.asarray([label == f"{crop}/Healthy" for label in classes])
        healthy_probability[row] = float(conditional[row, healthy_column].sum())
    return conditional, healthy_probability


def extract_embeddings(archive_path: Path, device: torch.device, cache_dir: Path):
    with zipfile.ZipFile(archive_path) as archive:
        members = []
        for info in archive.infolist():
            label_info = parse_label(info.filename)
            if label_info:
                crop, label = label_info
                members.append((info, crop, label))
        if not members:
            raise RuntimeError("No labeled Rice/Maize JPG images found in the archive.")

        labels = np.asarray([m[2] for m in members])
        crops = np.asarray([m[1] for m in members])
        cache_path = cache_dir / "resnet_features.npz"
        archive_stat = archive_path.stat()
        cache_fingerprint = f"{archive_stat.st_size}:{archive_stat.st_mtime_ns}"
        if cache_path.exists():
            cached = np.load(cache_path, allow_pickle=False)
            if str(cached["fingerprint"].item()) == cache_fingerprint and len(cached["labels"]) == len(labels):
                print(f"CV health: reusing cached ResNet50 features for {len(labels)} images.", flush=True)
                return cached["features"], labels, crops, members
        weights = ResNet50_Weights.IMAGENET1K_V2
        transform = weights.transforms()
        network = resnet50(weights=weights).to(device).eval()
        extractor = torch.nn.Sequential(*list(network.children())[:-1]).to(device).eval()
        vectors: list[np.ndarray] = []
        print(f"CV health: extracting frozen ResNet50 features for {len(members)} labeled images on {device}.", flush=True)
        with torch.inference_mode():
            for start in range(0, len(members), 12):
                batch = []
                for info, _crop, _label in members[start:start + 12]:
                    with archive.open(info) as raw:
                        with Image.open(raw) as image:
                            batch.append(transform(image.convert("RGB")))
                batch_vectors = extractor(torch.stack(batch).to(device)).flatten(1).cpu().numpy()
                vectors.extend(batch_vectors)
                done = min(start + len(batch), len(members))
                if done == len(members) or done % 96 == 0:
                    print(f"CV health: embedded {done}/{len(members)} images.", flush=True)
        del extractor, network
        features = np.asarray(vectors, dtype=np.float32)
        np.savez_compressed(cache_path, features=features, labels=labels, fingerprint=cache_fingerprint)
        return features, labels, crops, members


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--archive", type=Path, default=DEFAULT_ARCHIVE)
    parser.add_argument("--output-dir", type=Path, default=OUTPUT_DIR)
    args = parser.parse_args()
    if not args.archive.is_file():
        raise SystemExit(f"Dataset archive not found: {args.archive}")
    args.output_dir.mkdir(parents=True, exist_ok=True)
    images_dir = args.output_dir / "images"

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    features, labels, crops, members = extract_embeddings(args.archive, device, args.output_dir)
    indices = np.arange(len(labels))
    train_indices, test_indices = train_test_split(indices, test_size=0.2, random_state=42, stratify=labels)
    model = LogisticRegression(max_iter=2000, class_weight="balanced", C=0.5)
    model.fit(features[train_indices], labels[train_indices])

    test_features = features[test_indices]
    probabilities = model.predict_proba(test_features)
    classes = model.classes_
    class_prediction = classes[probabilities.argmax(axis=1)]
    conditional_probabilities, healthy_probability = crop_condition_probabilities(
        probabilities, classes, crops[test_indices]
    )
    predicted_status = np.where(healthy_probability >= 0.5, "Healthy", "Affected")
    true_status = np.where(np.char.endswith(labels[test_indices].astype(str), "/Healthy"), "Healthy", "Affected")
    metrics = {
        "images": int(len(labels)),
        "classes": int(len(classes)),
        "train_images": int(len(train_indices)),
        "test_images": int(len(test_indices)),
        "status_labels": {"Healthy": int((true_status == "Healthy").sum()), "Affected (disease or pest)": int((true_status == "Affected").sum())},
        "health_status": {
            "accuracy": float(accuracy_score(true_status, predicted_status)),
            "precision_affected": float(precision_score(true_status, predicted_status, pos_label="Affected", zero_division=0)),
            "recall_affected": float(recall_score(true_status, predicted_status, pos_label="Affected", zero_division=0)),
            "f1_affected": float(f1_score(true_status, predicted_status, pos_label="Affected", zero_division=0)),
            "confusion_matrix_order_healthy_affected": confusion_matrix(true_status, predicted_status, labels=["Healthy", "Affected"]).tolist(),
        },
        "condition_classifier": {
            "accuracy": float(accuracy_score(labels[test_indices], class_prediction)),
            "macro_f1": float(f1_score(labels[test_indices], class_prediction, average="macro")),
            "report": classification_report(labels[test_indices], class_prediction, output_dict=True, zero_division=0),
        },
        "evaluation": "Stratified 80/20 image-level holdout; ImageNet-pretrained ResNet50 features + logistic regression.",
        "source": "ICAR Crop Disease and Insect-pest Image Dataset for Rice and Maize (AIKosh); verify ICAR Data Use License before redistribution.",
    }
    joblib.dump({"classifier": model, "classes": classes.tolist(), "weights": "ResNet50 ImageNet V2"}, args.output_dir / "crop_health_classifier.joblib")

    examples = []
    images_dir.mkdir(parents=True, exist_ok=True)
    example_rng = np.random.default_rng(2026)
    with zipfile.ZipFile(args.archive) as archive:
        # Use a fixed random held-out image per source class. The demo farmer
        # profiles are synthetic; do not cherry-pick only correct predictions.
        for label in sorted(set(labels)):
            positions = [pos for pos, source_index in enumerate(test_indices) if labels[source_index] == label]
            pos = int(example_rng.choice(positions))
            source_index = int(test_indices[pos])
            info, crop, actual_label = members[source_index]
            predicted_healthy = predicted_status[pos] == "Healthy"
            if predicted_healthy:
                predicted_label = f"{crop}/Healthy"
                confidence = float(healthy_probability[pos])
            else:
                eligible = np.asarray([c.startswith(crop + "/") and not c.endswith("/Healthy") for c in classes])
                p = conditional_probabilities[pos].copy()
                p[~eligible] = -1
                predicted_label = str(classes[int(p.argmax())])
                confidence = float(p.max())
            image_name = f"case_{len(examples) + 1:02d}{Path(info.filename).suffix.lower()}"
            with archive.open(info) as source, (images_dir / image_name).open("wb") as target:
                shutil.copyfileobj(source, target)
            examples.append({
                "farmer_id": f"CV-DEMO-{len(examples) + 1:03d}",
                "farmer_name": f"Demo Farmer {len(examples) + 1:02d}",
                "crop": crop,
                "status": "Healthy" if predicted_healthy else "Disease or pest detected",
                "condition": pretty_condition(predicted_label),
                "confidence": round(confidence, 4),
                "reference_label": pretty_condition(str(actual_label)),
                "prediction_correct": str(class_prediction[pos]) == str(actual_label),
                "image_name": image_name,
            })

    results = {"metrics": metrics, "examples": examples}
    with (args.output_dir / "results.json").open("w", encoding="utf-8") as handle:
        json.dump(results, handle, indent=2)
    print(json.dumps({"metrics": metrics["health_status"], "class_accuracy": metrics["condition_classifier"]["accuracy"],
                      "macro_f1": metrics["condition_classifier"]["macro_f1"], "examples": len(examples),
                      "model": str(args.output_dir / "crop_health_classifier.joblib"),
                      "results": str(args.output_dir / "results.json")}, indent=2), flush=True)


if __name__ == "__main__":
    main()
